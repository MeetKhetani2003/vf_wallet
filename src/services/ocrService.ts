import * as Crypto from 'expo-crypto';
import * as FileSystem from 'expo-file-system/legacy';
import * as ImageManipulator from 'expo-image-manipulator';
import { ExtractedPaymentDetails, Transaction } from '../types';
import { rupeesToPaise, formatPaiseToINR } from '../utils/currency';
import { adminApi } from './api';

// Dynamic import of Native ML Kit Text Recognition (Dev Build / Standalone APK)
let NativeTextRecognition: any = null;
let TextRecognitionScriptEnum: any = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const mlkit = require('@react-native-ml-kit/text-recognition');
  NativeTextRecognition = mlkit.default || mlkit;
  TextRecognitionScriptEnum = mlkit.TextRecognitionScript || null;
} catch {
  NativeTextRecognition = null;
}

interface AmountCandidate {
  value: number;
  score: number;
  source: string;
  explicitCurrency: boolean;
}

interface SpatialLayoutResult {
  spatialText: string;
  heroNumbers: number[];
}

/**
 * Detects real image mime type & filetype from base64 magic bytes.
 */
function detectImageFormat(base64: string, uri: string): { mime: string; filetype: string } {
  if (base64.startsWith('iVBOR')) {
    return { mime: 'image/png', filetype: 'PNG' };
  }
  if (base64.startsWith('/9j/')) {
    return { mime: 'image/jpeg', filetype: 'JPG' };
  }
  if (base64.startsWith('UklGR')) {
    return { mime: 'image/webp', filetype: 'WEBP' };
  }
  const lower = uri.toLowerCase();
  if (lower.endsWith('.png')) return { mime: 'image/png', filetype: 'PNG' };
  return { mime: 'image/jpeg', filetype: 'JPG' };
}

/**
 * Parses an Indian-formatted currency string (e.g. "1,25,000.50" or "3000.00") into a float.
 */
function parseIndianNumber(raw: string): number | null {
  let cleaned = raw.replace(/[,\s]/g, '');
  // If OCR read comma as dot in thousands like "15.000" or "1.50.000"
  if (/^\d{1,3}(?:\.\d{2,3})*\.\d{3}$/.test(cleaned)) {
    cleaned = cleaned.replace(/\./g, '');
  }
  if (!/^\d+(?:\.\d{1,2})?$/.test(cleaned)) return null;
  const val = parseFloat(cleaned);
  if (isNaN(val) || val < 1 || val > 100000000) return null;
  return val;
}

/**
 * Parses Indian English rupee words like:
 * "Rupees One Thousand Nine Hundred Ninety Nine Only" -> 1999
 * "Fifteen Thousand Rupees Only" -> 15000
 */
function parseRupeesInWords(text: string): number | null {
  const match =
    text.match(/rupees\s+([a-z\s\-]+?)(?:\s+only|\)|$|\n\n)/i) ||
    text.match(/([a-z\s\-]{3,60})\s+rupees\s+only\b/i);
  if (!match || !match[1]) return null;

  const words = match[1]
    .toLowerCase()
    .replace(/[^a-z\s]/g, ' ')
    .split(/\s+/)
    .filter((w) => w && w !== 'and');

  const small: Record<string, number> = {
    zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5,
    six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
    eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15,
    sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
    twenty: 20, thirty: 30, forty: 40, fifty: 50,
    sixty: 60, seventy: 70, eighty: 80, ninety: 90,
  };
  const scales: Record<string, number> = {
    hundred: 100,
    thousand: 1000,
    lakh: 100000,
    lac: 100000,
    crore: 10000000,
  };

  let total = 0;
  let current = 0;
  let matchedAny = false;

  for (const w of words) {
    if (small[w] !== undefined) {
      current += small[w];
      matchedAny = true;
    } else if (w === 'hundred') {
      current = (current || 1) * 100;
      matchedAny = true;
    } else if (scales[w] !== undefined) {
      total += (current || 1) * scales[w];
      current = 0;
      matchedAny = true;
    } else if (w === 'only' || w === 'paise') {
      break;
    }
  }

  const result = total + current;
  return matchedAny && result >= 1 && result <= 100000000 ? result : null;
}

/**
 * Checks if a line represents non-transaction amounts (balances, cashback, offers, limits).
 */
function isPromoOrBalanceLine(contextText: string): boolean {
  return /\b(?:available\s*bal(?:ance)?|avl\.?\s*bal(?:ance)?|closing\s*bal(?:ance)?|opening\s*bal(?:ance)?|ledger\s*bal(?:ance)?|current\s*bal(?:ance)?|total\s*bal(?:ance)?|wallet\s*bal(?:ance)?|account\s*bal(?:ance)?|remaining\s*bal(?:ance)?|bal(?:ance)?\s*[:\-]|cashback|cash\s*back|reward|scratch\s*card|win\s*up\s*to|earn\s*up\s*to|get\s*up\s*to|discount|voucher|coupon|offer|interest\s*rate|credit\s*limit|daily\s*limit|convenience\s*fee|platform\s*fee|gst|charges)\b/i.test(
    contextText
  );
}

/**
 * Checks if a numeric string is likely a year, mobile number, UTR, duration, or masked account digits.
 */
function isNoiseNumber(numStr: string, line: string): boolean {
  const digitsOnly = numStr.replace(/[^0-9]/g, '');
  const val = parseFloat(numStr.replace(/,/g, ''));

  // Ignore "Paid in 1.51s", "Paid in 1.76 Seconds"
  if (/paid\s+in\b/i.test(line) && /(?:s\b|sec|second)/i.test(line)) {
    return true;
  }
  const escapedNum = numStr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Ignore numbers directly followed by 's' (seconds), KB/s, MB/s, 5G, 4G
  if (new RegExp(`${escapedNum}\\s*(?:s\\b|sec|second|kb\\/s|mb\\/s|ms\\b|hz\\b)`, 'i').test(line)) {
    return true;
  }
  // Ignore 10-digit Indian mobile numbers (unless clearly prefixed by currency symbol)
  if (digitsOnly.length === 10 && /^[6-9]/.test(digitsOnly) && !numStr.includes(',')) {
    return true;
  }
  // Ignore phone lines like +91 9876543210 or 98765 43210
  if (/(?:\+91|mobile|phone|contact)\s*[:\-]?\s*/i.test(line) && digitsOnly.length >= 5 && !/[₹]|Rs\.?|INR/i.test(line)) {
    return true;
  }
  // Ignore 11+ digit numbers (UTRs, account numbers, order IDs)
  if (digitsOnly.length >= 11 && !numStr.includes('.')) {
    return true;
  }
  // Ignore 4-digit years (2015-2040) unless preceded by explicit currency symbol
  if (
    digitsOnly.length === 4 &&
    val >= 2015 &&
    val <= 2040 &&
    !/[₹]|Rs\.?|INR/i.test(line)
  ) {
    return true;
  }
  // Ignore masked account digits like XX1234, ****5678, ••••1234, A/C 1234, Bank - 4888
  if (
    new RegExp(
      `(?:x{2,}|\\*{2,}|•{2,}|●{2,}|ending\\s*(?:with|in)?|a\\/c\\s*(?:no\\.?)?|account\\s*(?:no\\.?)?|ifsc|bank\\s*[-:])\\s*[-:]?\\s*${digitsOnly}`,
      'i'
    ).test(line)
  ) {
    return true;
  }
  // Ignore percentages (battery 99%, cashback 5%)
  if (new RegExp(`${digitsOnly}\\s*%`).test(line)) {
    return true;
  }
  // Ignore time tokens like 12:30 or 10:59
  if (new RegExp(`(?:${digitsOnly}:\\d{2}|\\d{1,2}:${digitsOnly})`).test(line)) {
    return true;
  }
  // Ignore dates like 18 Nov, 18-Nov, 7th Nov, 18/11/2026
  if (
    new RegExp(
      `\\b${digitsOnly}(?:st|nd|rd|th)?[\\s\\-\\/](?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec|\\d{1,2}[\\/-])`,
      'i'
    ).test(line)
  ) {
    return true;
  }
  return false;
}

/**
 * Reconstructs natural reading order (top-to-bottom rows, left-to-right columns)
 * from ML Kit `blocks` bounding boxes so 2-column tables stay on the same line,
 * and identifies oversized Hero font numbers using line height.
 */
function extractSpatialLayout(blocks: any[]): SpatialLayoutResult {
  if (!Array.isArray(blocks) || blocks.length === 0) {
    return { spatialText: '', heroNumbers: [] };
  }

  interface PositionedLine {
    text: string;
    top: number;
    left: number;
    height: number;
    centerY: number;
  }

  const allLines: PositionedLine[] = [];
  for (const block of blocks) {
    const blockLines = Array.isArray(block?.lines) ? block.lines : [];
    for (const line of blockLines) {
      const text = typeof line?.text === 'string' ? line.text.trim() : '';
      if (!text) continue;
      const frame = line.frame || block.frame;
      if (frame && typeof frame.top === 'number' && typeof frame.height === 'number') {
        allLines.push({
          text,
          top: frame.top,
          left: typeof frame.left === 'number' ? frame.left : 0,
          height: Math.max(1, frame.height),
          centerY: frame.top + frame.height / 2,
        });
      }
    }
  }

  if (allLines.length === 0) {
    return { spatialText: '', heroNumbers: [] };
  }

  // Median line height to separate body text vs oversized Hero amount
  const sortedHeights = allLines.map((l) => l.height).sort((a, b) => a - b);
  const medianHeight = sortedHeights[Math.floor(sortedHeights.length / 2)] || 24;
  const heroThreshold = Math.max(32, medianHeight * 1.45);

  const heroNumbers: number[] = [];
  for (const l of allLines) {
    if (l.height >= heroThreshold && /\d/.test(l.text) && !isPromoOrBalanceLine(l.text)) {
      const normalized = l.text
        .replace(/(\d),\s+(\d{2,3})\b/g, '$1,$2')
        .replace(/(\d)\.(\d{3})(?!\d)/g, '$1,$2');
      const m = normalized.match(/([0-9]{1,3}(?:,[0-9]{2,3})+(?:\.[0-9]{1,2})?|[0-9]+(?:\.[0-9]{1,2})?)/);
      if (m && m[1] && !isNoiseNumber(m[1], normalized)) {
        const val = parseIndianNumber(m[1]);
        if (val !== null) heroNumbers.push(val);
      }
    }
  }

  // Group lines into visual rows by vertical centerY
  const sortedByY = allLines.slice().sort((a, b) => a.centerY - b.centerY || a.left - b.left);
  const rows: PositionedLine[][] = [];

  for (const line of sortedByY) {
    const lastRow = rows[rows.length - 1];
    if (lastRow) {
      const rowAvgY = lastRow.reduce((sum, item) => sum + item.centerY, 0) / lastRow.length;
      const rowAvgH = lastRow.reduce((sum, item) => sum + item.height, 0) / lastRow.length;
      const tolerance = Math.max(12, Math.min(rowAvgH, line.height) * 0.65);
      if (Math.abs(line.centerY - rowAvgY) <= tolerance) {
        lastRow.push(line);
        continue;
      }
    }
    rows.push([line]);
  }

  const spatialText = rows
    .map((row) =>
      row
        .slice()
        .sort((a, b) => a.left - b.left)
        .map((l) => l.text)
        .join('   ')
    )
    .join('\n');

  return { spatialText, heroNumbers };
}

/**
 * Calls OCR.space cloud API with specified engine (1 or 2).
 */
async function callOcrSpace(
  base64: string,
  mime: string,
  filetype: string,
  engine: '1' | '2'
): Promise<string> {
  const keys = ['K87899148788957', 'K88328135888957', 'K89457812888957', 'helloworld'];

  for (const apiKey of keys) {
    try {
      const params = new URLSearchParams();
      params.append('base64Image', `data:${mime};base64,${base64}`);
      params.append('language', 'eng');
      params.append('isOverlayRequired', 'false');
      params.append('filetype', filetype);
      params.append('detectOrientation', 'true');
      params.append('scale', 'true');
      params.append('OCREngine', engine);

      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 16000);

      const response = await fetch('https://api.ocr.space/parse/image', {
        method: 'POST',
        headers: {
          apikey: apiKey,
          'Content-Type': 'application/x-www-form-urlencoded',
        },
        body: params.toString(),
        signal: controller.signal,
      });

      clearTimeout(timeoutId);

      if (response.ok) {
        const data = await response.json();
        if (data?.IsErroredOnProcessing) {
          console.warn(
            `OCR.space Engine ${engine} error (${apiKey}):`,
            data.ErrorMessage || data.ErrorDetails
          );
          continue;
        }
        const parsedText = data?.ParsedResults?.[0]?.ParsedText?.trim();
        if (parsedText && parsedText.length > 0) {
          return parsedText;
        }
      }
    } catch (err) {
      console.warn(`OCR Engine ${engine} attempt (${apiKey}) failed:`, err);
    }
  }

  return '';
}

/**
 * Merges two ExtractedPaymentDetails objects (e.g., ML Kit + Cloud OCR Engine 2),
 * selecting the highest-confidence amount candidate across both engines rather than
 * blindly keeping weak guesses.
 */
function mergeExtracted(
  primary: ExtractedPaymentDetails,
  secondary: ExtractedPaymentDetails
): ExtractedPaymentDetails {
  const pScore = primary.amountScore ?? (primary.amountPaise !== null ? 50 : 0);
  const sScore = secondary.amountScore ?? (secondary.amountPaise !== null ? 50 : 0);

  let amountPaise: number | null = primary.amountPaise;
  let amountScore = pScore;
  let hasExplicitCurrency = Boolean(primary.hasExplicitCurrency);

  if (primary.amountPaise === null && secondary.amountPaise !== null) {
    amountPaise = secondary.amountPaise;
    amountScore = sScore;
    hasExplicitCurrency = Boolean(secondary.hasExplicitCurrency);
  } else if (primary.amountPaise !== null && secondary.amountPaise !== null) {
    // Explicit currency or clearly stronger candidate beats bare numeric guess
    const secondaryMuchStronger =
      (secondary.hasExplicitCurrency && !primary.hasExplicitCurrency) ||
      sScore >= pScore + 15;
    if (secondaryMuchStronger) {
      amountPaise = secondary.amountPaise;
      amountScore = sScore;
      hasExplicitCurrency = Boolean(secondary.hasExplicitCurrency);
    }
  }

  const amountFormatted = amountPaise !== null ? formatPaiseToINR(amountPaise) : null;
  const utrNumber = primary.utrNumber ?? secondary.utrNumber;
  const upiRefNumber = primary.upiRefNumber ?? secondary.upiRefNumber ?? utrNumber;
  const transactionId =
    primary.transactionId ??
    secondary.transactionId ??
    (utrNumber ? `TXN-${utrNumber}` : null);
  const paymentStatus = primary.paymentStatus ?? secondary.paymentStatus;
  const senderName = primary.senderName ?? secondary.senderName;
  const receiverName = primary.receiverName ?? secondary.receiverName;
  const transactionDate = primary.transactionDate ?? secondary.transactionDate;
  const transactionTime = primary.transactionTime ?? secondary.transactionTime;
  const upiId = primary.upiId ?? secondary.upiId;
  const paymentAppName = primary.paymentAppName ?? secondary.paymentAppName;
  const bankDetails = primary.bankDetails ?? secondary.bankDetails;

  const missingFields: string[] = [];
  let confidence = 0;
  if (amountPaise !== null) confidence += 35;
  else missingFields.push('Transaction Amount');
  if (utrNumber !== null) confidence += 30;
  else missingFields.push('UTR / Reference Number');
  if (paymentStatus !== null) confidence += 10;
  if (receiverName !== null || senderName !== null) confidence += 10;
  if (transactionDate !== null || transactionTime !== null) confidence += 10;
  if (paymentAppName !== null || upiId !== null) confidence += 5;

  const combinedRawText =
    primary.rawText && secondary.rawText && primary.rawText !== secondary.rawText
      ? `${primary.rawText}\n--- ENGINE MERGE ---\n${secondary.rawText}`
      : primary.rawText || secondary.rawText;

  return {
    amountPaise,
    amountFormatted,
    senderName,
    receiverName,
    transactionDate,
    transactionTime,
    utrNumber,
    upiRefNumber,
    transactionId,
    paymentStatus,
    upiId,
    paymentAppName,
    bankDetails,
    ocrConfidence: Math.min(100, confidence),
    rawText: combinedRawText,
    isComplete: amountPaise !== null && utrNumber !== null,
    missingFields,
    amountScore,
    hasExplicitCurrency,
  };
}

/**
 * Resizes and compresses any image URI (including huge PNGs/camera shots) into
 * a crisp <= 1200px JPEG file with base64 so both ML Kit and Cloud OCR succeed reliably.
 */
async function prepareNormalizedJpeg(imageUri: string): Promise<{
  cacheUri: string;
  base64: string;
} | null> {
  try {
    const first = await ImageManipulator.manipulateAsync(
      imageUri,
      [{ resize: { width: 1200 } }],
      { compress: 0.8, format: ImageManipulator.SaveFormat.JPEG, base64: true }
    );
    if (first.base64) {
      // OCR.space free tier limit is 1024 KB (~1,360,000 base64 chars); stay safely under 900KB
      if (first.base64.length > 900000) {
        const smaller = await ImageManipulator.manipulateAsync(
          imageUri,
          [{ resize: { width: 920 } }],
          { compress: 0.65, format: ImageManipulator.SaveFormat.JPEG, base64: true }
        );
        if (smaller.base64) {
          return { cacheUri: smaller.uri, base64: smaller.base64 };
        }
      }
      return { cacheUri: first.uri, base64: first.base64 };
    }
  } catch (e) {
    console.warn('Image normalization skipped:', e);
  }
  return null;
}

export const ocrService = {
  /**
   * Generates SHA-256 cryptographic hash of image file for duplicate screenshot detection.
   */
  async computeImageHash(imageUri: string): Promise<string> {
    try {
      if (imageUri.startsWith('file://') || imageUri.startsWith('content://')) {
        const fileInfo = await FileSystem.getInfoAsync(imageUri);
        if (fileInfo.exists) {
          const base64 = await FileSystem.readAsStringAsync(imageUri, {
            encoding: FileSystem.EncodingType.Base64,
          });
          return await Crypto.digestStringAsync(
            Crypto.CryptoDigestAlgorithm.SHA256,
            base64
          );
        }
      }
      return await Crypto.digestStringAsync(
        Crypto.CryptoDigestAlgorithm.SHA256,
        imageUri
      );
    } catch (e) {
      console.warn('Could not compute exact file hash, generating URI hash:', e);
      return await Crypto.digestStringAsync(
        Crypto.CryptoDigestAlgorithm.SHA256,
        `${imageUri}-${Date.now()}`
      );
    }
  },

  /**
   * Performs multi-engine text recognition on the given image URI.
   */
  async recognizeText(imageUri: string): Promise<string> {
    try {
      if (NativeTextRecognition && typeof NativeTextRecognition.recognize === 'function') {
        const result = await NativeTextRecognition.recognize(imageUri);
        if (result) {
          const layout = extractSpatialLayout(result.blocks || []);
          const text = layout.spatialText || result.text?.trim() || '';
          if (text) return text;
        }
      }
    } catch {
      console.warn('Native ML Kit unavailable, trying cloud OCR...');
    }

    try {
      const norm = await prepareNormalizedJpeg(imageUri);
      const base64 =
        norm?.base64 ||
        (await FileSystem.readAsStringAsync(imageUri, {
          encoding: FileSystem.EncodingType.Base64,
        }));
      if (base64) {
        const { mime, filetype } = detectImageFormat(base64, imageUri);
        const text2 = await callOcrSpace(base64, mime, filetype, '2');
        if (text2) return text2;
        const text1 = await callOcrSpace(base64, mime, filetype, '1');
        if (text1) return text1;
      }
    } catch (fallbackError) {
      console.warn('Fallback OCR error:', fallbackError);
    }

    return '';
  },

  /**
   * High-accuracy structured parsing engine tuned on real Indian payment receipts:
   * WhatsApp Pay, Paytm, PhonePe, Google Pay, BHIM UPI, Axis/ICICI/HDFC/SBI/Kotak/BOB,
   * CRED, Amazon Pay, Super.money, FamPay, Navi, BharatPe, Bank NEFT/IMPS/RTGS.
   */
  parsePaymentText(rawText: string, heroHints: number[] = []): ExtractedPaymentDetails {
    // 1. Normalize unicode whitespace & common OCR misreads of ₹ and Indian numbers
    let normalizedText = rawText
      .replace(/\r\n/g, '\n')
      .replace(/[\u00A0\u200B\u200C\u200D\uFEFF]/g, ' ')
      .replace(/[₹₨]/g, '₹');

    // Fix OCR misreading comma as dot in thousands like "₹15.000" or "1.50.000"
    normalizedText = normalizedText.replace(/(\d)\.(\d{3})(?!\d)/g, '$1,$2');
    // Fix OCR inserting space after comma like "1, 25, 000" -> "1,25,000"
    normalizedText = normalizedText.replace(/(?<=\d),\s+(?=\d{2,3}\b)/g, ',');
    // Fix OCR separating thousands by space after currency like "₹ 15 000"
    normalizedText = normalizedText.replace(
      /(₹|Rs\.?|INR)\s*(\d{1,3})\s+(\d{3})\b/gi,
      '$1$2,$3'
    );
    // Normalize Rs / Rs. / INR / Devanagari रु. / र directly before numbers to ₹
    normalizedText = normalizedText.replace(/\b(?:rs\.?|inr)\s*([0-9])/gi, '₹$1');
    normalizedText = normalizedText.replace(/(^|[\s\n])(?:रु\.?|र)\s*([0-9])/gm, '$1₹$2');

    // Convert OCR-corrupted rupee symbol glyphs (·, ・, ミ, 〒, ‡, †, •, *, ~, =, ^, ¢, €, ¥, £, ₽, ?) directly before numbers into ₹
    // NOTE: Strictly excludes ASCII letters (r/t/p/f/z) so IDs like T2611... or R123 are never corrupted!
    normalizedText = normalizedText.replace(
      /(^|[\s\n])([·・ミ〒‡†•*~=^¢€¥£₽?])\s*([0-9]{1,3}(?:,[0-9]{2,3})*(?:\.[0-9]{1,2})?|[0-9]{2,7}(?:\.[0-9]{1,2})?)(?!\s*(?:s\b|sec|second|%|am\b|pm\b|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|:|\/|-|\d{2}))/gim,
      '$1₹$3'
    );

    const lines = normalizedText
      .split('\n')
      .map((l) => l.trim())
      .filter((l) => l.length > 0);

    let amountPaise: number | null = null;
    let amountFormatted: string | null = null;
    let senderName: string | null = null;
    let receiverName: string | null = null;
    let transactionDate: string | null = null;
    let transactionTime: string | null = null;
    let utrNumber: string | null = null;
    let upiRefNumber: string | null = null;
    let transactionId: string | null = null;
    let paymentStatus: string | null = null;
    let upiId: string | null = null;
    let paymentAppName: string | null = null;
    let bankDetails: string | null = null;

    const lowerText = normalizedText.toLowerCase();

    // =========================================================================
    // 1. DETECT PAYMENT APP
    // =========================================================================
    if (
      lowerText.includes('payments on whatsapp') ||
      lowerText.includes('whatsapp pay') ||
      lowerText.includes('whatsapp')
    ) {
      paymentAppName = 'WhatsApp Pay';
    } else if (
      lowerText.includes('bhim') ||
      lowerText.includes("bharat's own payments app")
    ) {
      paymentAppName = 'BHIM UPI';
    } else if (
      lowerText.includes('phonepe transaction id') ||
      lowerText.includes('powered by phonepe') ||
      (lowerText.includes('phonepe') && !lowerText.includes('via phonepe')) ||
      lowerText.includes('phone pe') ||
      (lowerText.includes('transaction successful') && /\bt\d{18,}/i.test(normalizedText))
    ) {
      paymentAppName = 'PhonePe';
    } else if (
      lowerText.includes('paytm') ||
      lowerText.includes('раутт') ||
      /\bpaym\b/i.test(normalizedText) ||
      (lowerText.includes('money sent successfully') && lowerText.includes('upi ref no'))
    ) {
      paymentAppName = 'Paytm';
    } else if (
      lowerText.includes('google pay') ||
      lowerText.includes('gpay') ||
      lowerText.includes('google transaction id') ||
      /\bcicag/i.test(normalizedText)
    ) {
      paymentAppName = 'Google Pay';
    } else if (lowerText.includes('axis bank')) {
      paymentAppName = 'Axis Bank UPI';
    } else if (lowerText.includes('cred')) {
      paymentAppName = 'CRED';
    } else if (lowerText.includes('amazon pay')) {
      paymentAppName = 'Amazon Pay';
    } else if (lowerText.includes('fampay')) {
      paymentAppName = 'FamPay';
    } else if (lowerText.includes('super.money') || lowerText.includes('supermoney')) {
      paymentAppName = 'Super.money';
    } else if (lowerText.includes('navi')) {
      paymentAppName = 'Navi UPI';
    } else if (lowerText.includes('mobikwik')) {
      paymentAppName = 'MobiKwik';
    } else if (lowerText.includes('bharatpe')) {
      paymentAppName = 'BharatPe';
    } else if (lowerText.includes('slice')) {
      paymentAppName = 'Slice';
    } else if (lowerText.includes('jupiter')) {
      paymentAppName = 'Jupiter';
    } else if (lowerText.includes('payzapp')) {
      paymentAppName = 'PayZapp';
    } else if (lowerText.includes('airtel payments')) {
      paymentAppName = 'Airtel Payments Bank';
    } else if (/\bneft\b/i.test(normalizedText)) {
      paymentAppName = 'Bank NEFT';
    } else if (/\bimps\b/i.test(normalizedText)) {
      paymentAppName = 'Bank IMPS';
    } else if (/\brtgs\b/i.test(normalizedText)) {
      paymentAppName = 'Bank RTGS';
    } else if (
      lowerText.includes('yono') ||
      lowerText.includes('imobile') ||
      lowerText.includes('hdfc') ||
      lowerText.includes('icici') ||
      lowerText.includes('kotak') ||
      lowerText.includes('state bank of india') ||
      lowerText.includes('bank of baroda') ||
      lowerText.includes('bank of india')
    ) {
      paymentAppName = 'Bank UPI / Transfer';
    }

    // =========================================================================
    // 2. DETECT PAYMENT STATUS
    // =========================================================================
    if (
      /\b(paid|success|successful|successfully|completed|payment successful|payment completed|transaction successful|money sent successfully|sent successfully|transferred|credited)\b/i.test(
        normalizedText
      )
    ) {
      paymentStatus = 'SUCCESS';
    } else if (/\b(pending|processing|in progress|awaiting)\b/i.test(normalizedText)) {
      paymentStatus = 'PENDING';
    } else if (/\b(failed|declined|rejected|unsuccessful)\b/i.test(normalizedText)) {
      paymentStatus = 'FAILED';
    }

    // =========================================================================
    // 3. HIGH-ACCURACY SCORED AMOUNT EXTRACTION
    // =========================================================================
    const candidates: AmountCandidate[] = [];
    const addCandidate = (
      rawNum: string,
      score: number,
      line: string,
      source: string,
      explicitCurrency: boolean
    ) => {
      if (isNoiseNumber(rawNum, line)) return;
      const val = parseIndianNumber(rawNum);
      if (val !== null) {
        let adjustedScore = score;
        if (rawNum.includes(',')) adjustedScore += 15;
        if (/\.\d{2}$/.test(rawNum)) adjustedScore += 10;
        if (val < 10 && score < 95) adjustedScore -= 25;
        // Hero font height boost from ML Kit spatial analysis
        if (heroHints.some((h) => Math.abs(h - val) < 0.01)) {
          adjustedScore += 35;
        }
        candidates.push({ value: val, score: adjustedScore, source, explicitCurrency });
      }
    };

    // Pass A: Line-by-line explicit currency symbol scan (checks FULL line + prevLine for Balance/Cashback filtering)
    const currencyLineRegex =
      /(?:₹|Rs\.?|INR|¥|€|£)\s*([0-9]{1,3}(?:,[0-9]{2,3})+(?:\.[0-9]{1,2})?|[0-9]+(?:\.[0-9]{1,2})?)/gi;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const prevLine = i > 0 ? lines[i - 1] : '';
      const isPromoOrBal = isPromoOrBalanceLine(`${prevLine} ${line}`);
      let m: RegExpExecArray | null;
      currencyLineRegex.lastIndex = 0;
      while ((m = currencyLineRegex.exec(line)) !== null) {
        addCandidate(
          m[1],
          isPromoOrBal ? 12 : 120,
          line,
          'explicit-currency',
          !isPromoOrBal
        );
      }
    }

    // Pass B: Amount written in words (e.g. "Rupees Fifteen Thousand Only")
    const wordsAmount = parseRupeesInWords(normalizedText);
    if (wordsAmount !== null) {
      candidates.push({
        value: wordsAmount,
        score: 115,
        source: 'rupees-in-words',
        explicitCurrency: true,
      });
    }

    // Pass C: Contextual line-by-line scanning
    const amountLabelRegex =
      /\b(?:total\s*amount|bill\s*amount|paid\s*amount|transfer(?:red)?\s*amount|amount\s*paid|net\s*amount|you\s*paid|amount|debited|transferred|sum\s*of|received|paid|sent|payment\s*of|transfer\s*of|payment\s*to|paid\s*to|transfer\s*to|to\s+[a-z])\b/i;

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const prevLine = i > 0 ? lines[i - 1] : '';
      const prev2Line = i > 1 ? lines[i - 2] : '';
      const nextLine = i < lines.length - 1 ? lines[i + 1] : '';

      if (/paid\s+in\b/i.test(line)) continue;
      if (isPromoOrBalanceLine(line)) continue;

      // C1. Labeled amount on same line (e.g. "Amount: 15,000" or "Paid to ABC   15,000")
      const sameLineLabeled = line.match(
        /(?:total\s*amount|bill\s*amount|paid\s*amount|amount\s*paid|you\s*paid|amount|debited|transferred|total|paid|sent|payment\s*of|transfer\s*of)\s*[:=\-]?\s*(?:₹|Rs\.?|INR|¥|€|£)?\s*([0-9]{1,3}(?:,[0-9]{2,3})*(?:\.[0-9]{1,2})?|[0-9]{2,7}(?:\.[0-9]{1,2})?)\s*(?:\/-)?\b/i
      );
      if (sameLineLabeled && sameLineLabeled[1] && !isPromoOrBalanceLine(prevLine)) {
        const hasCurr = /(?:₹|Rs\.?|INR)/i.test(sameLineLabeled[0]);
        addCandidate(sameLineLabeled[1], hasCurr ? 120 : 105, line, 'labeled-same-line', hasCurr);
      }

      // C2. Hero standalone numeric line (with or without currency symbol, with or without /-)
      const heroLine = line.match(
        /^(?:[+\-]\s*)?(?:₹|Rs\.?|INR|¥|€|£|₽)?\s*([0-9]{1,3}(?:,[0-9]{2,3})*(?:\.[0-9]{1,2})?|[0-9]{2,7}(?:\.[0-9]{1,2})?)\s*(?:\/-)?$/i
      );
      if (heroLine && heroLine[1]) {
        const isTopStatusBarNoise = i < 2 && heroLine[1].replace(/[^0-9]/g, '').length <= 2;
        if (!isTopStatusBarNoise && !isPromoOrBalanceLine(prevLine)) {
          const nearContext =
            amountLabelRegex.test(prevLine) ||
            amountLabelRegex.test(prev2Line) ||
            amountLabelRegex.test(nextLine) ||
            /successful|completed|paid|sent|debited|payment\s*details|money\s*sent|transferred|payment\s*to/i.test(
              `${prev2Line} ${prevLine}`
            ) ||
            /successful|completed|paid|rupees|bank|utr|pay\s*again|split|view\s*details|from\b/i.test(
              nextLine
            );
          const hasCommaOrDecimal =
            heroLine[1].includes(',') || heroLine[1].includes('.');
          const isPrefixedWithCurrency = /^(?:[+\-]\s*)?(?:₹|Rs\.?|INR|¥|€|£|₽)/i.test(line);
          const score = isPrefixedWithCurrency
            ? 120
            : nearContext
            ? 98
            : hasCommaOrDecimal
            ? 82
            : 58;
          addCandidate(heroLine[1], score, line, 'hero-amount', isPrefixedWithCurrency);
        }
      }
    }

    // Pass D: Direct Hero spatial hints if regexes missed any standalone Hero line
    for (const hVal of heroHints) {
      if (!candidates.some((c) => Math.abs(c.value - hVal) < 0.01)) {
        candidates.push({
          value: hVal,
          score: 108,
          source: 'mlkit-hero-frame',
          explicitCurrency: false,
        });
      }
    }

    let bestAmountScore = 0;
    let hasExplicitCurrency = false;

    if (candidates.length > 0) {
      // Frequency consensus boost: if the same numeric amount appears in 2+ distinct signals, boost it!
      const countByValue = new Map<number, number>();
      for (const c of candidates) {
        if (c.score >= 50) {
          const k = Math.round(c.value * 100);
          countByValue.set(k, (countByValue.get(k) || 0) + 1);
        }
      }
      for (const c of candidates) {
        const freq = countByValue.get(Math.round(c.value * 100)) || 1;
        if (freq >= 2 && c.score >= 50) {
          c.score += Math.min(25, (freq - 1) * 15);
        }
      }

      candidates.sort((a, b) => b.score - a.score || b.value - a.value);
      const best = candidates[0];
      amountPaise = rupeesToPaise(best.value);
      amountFormatted = formatPaiseToINR(amountPaise);
      bestAmountScore = best.score;
      hasExplicitCurrency =
        best.explicitCurrency ||
        candidates.some((c) => Math.abs(c.value - best.value) < 0.01 && c.explicitCurrency);
    }

    // =========================================================================
    // 4. HIGH-ACCURACY UTR / TRANSACTION REFERENCE EXTRACTION
    // =========================================================================
    const repairNumericRef = (raw: string): string => {
      return raw
        .replace(/[\s\-]/g, '')
        .replace(/[Oo]/g, '0')
        .replace(/[Il|]/g, '1')
        .replace(/[^0-9]/g, '');
    };

    // Priority 1: Explicit 11-18 digit UTR / UPI Ref / RRN across all payment apps
    const explicitUtrRegex =
      /\b(?:UTR(?:\s*No\.?|\s*Number)?|(?:UPI|LIPI|UP1)\s*Ref(?:erence)?\s*(?:No\.?|ID|Number|Num)?|(?:UPI|LIPI|UP1)\s*transaction\s*(?:ID|No\.?)|RRN(?:\s*No\.?)?|IMPS\s*Ref(?:erence)?\s*(?:No\.?)?|NEFT\s*Ref(?:erence)?\s*(?:No\.?)?|Bank\s*Ref(?:erence)?\s*(?:No\.?|ID|Number)?|Transaction\s*Ref(?:erence)?\s*(?:No\.?|ID|Number)?|Txn\s*Ref(?:erence)?\s*(?:No\.?|ID|Number)?|Ref(?:erence)?\s*(?:No\.?|ID|Number)?|Chq[\/\s]*Ref\s*No\.?|Journal\s*(?:No\.?|Number)|Approval\s*(?:Code|Ref))\s*[:#\-\.\s]*\n?\s*([0-9OoIl|]{4}[\s\-]?[0-9OoIl|]{4}[\s\-]?[0-9OoIl|]{3,10}|[0-9OoIl|]{11,18})(?![0-9])/i;

    const p1Match = normalizedText.match(explicitUtrRegex);
    if (p1Match && p1Match[1]) {
      const clean = repairNumericRef(p1Match[1]);
      if (clean.length >= 11 && clean.length <= 18 && !/^91[6-9][0-9]{9}$/.test(clean)) {
        utrNumber = clean;
        upiRefNumber = clean;
      }
    }

    // Priority 2: Explicit Alphanumeric Bank / IMPS / NEFT / RTGS / UTR Reference ("UTR: SBIN123456...", "Ref No: N321...")
    if (!utrNumber) {
      const bankRefMatch = normalizedText.match(
        /\b(?:UTR(?:\s*No\.?|\s*Number)?|UPI\s*Ref(?:erence)?\s*(?:No\.?|ID)?|IMPS\s*Ref(?:erence)?\s*(?:No\.?)?|NEFT\s*Ref(?:erence)?\s*(?:No\.?)?|RTGS\s*Ref(?:erence)?\s*(?:No\.?)?|Bank\s*Ref(?:erence)?\s*(?:No\.?|ID)?|Transaction\s*ref(?:erence)?\s*(?:no\.?|number|id)?|Txn\s*Ref(?:erence)?\s*(?:no\.?|number|id)?|Ref(?:erence)?\s*(?:no\.?|number|id))\s*[:#\-\.\s]*\n?\s*([A-Z]{1,8}[A-Z0-9]{7,24})(?![A-Z0-9])/i
      );
      if (
        bankRefMatch &&
        bankRefMatch[1] &&
        /[0-9]{4,}/.test(bankRefMatch[1]) &&
        !/^(?:successful|completed|pending|transaction|reference)$/i.test(bankRefMatch[1])
      ) {
        utrNumber = bankRefMatch[1].trim();
        upiRefNumber = utrNumber;
      }
    }

    // Priority 3: Multiline window around Transaction ID / UPI Ref / UTR labels (works with 2-col spatial rows too)
    if (!utrNumber) {
      for (let i = 0; i < lines.length; i++) {
        if (
          /\b(?:UTR|UIR|UPI\s*Ref|LIPI\s*Ref|UPI\s*transaction|Transaction\s*ID|Txn\s*ID|Txn\s*No|Transaction\s*No|Reference\s*(?:No|ID|Number)|Ref\s*No|RRN|Order\s*ID|Bank\s*Ref|Transfer\s*ID|Payment\s*ID)\b/i.test(
            lines[i]
          )
        ) {
          const windowText = [
            lines[i],
            lines[i + 1] || '',
            lines[i + 2] || '',
            lines[i + 3] || '',
          ].join(' ');

          const idDigits = windowText.match(
            /(?<![0-9])([0-9OoIl|]{4}[\s\-]?[0-9OoIl|]{4}[\s\-]?[0-9OoIl|]{3,8}|[0-9OoIl|]{11,16})(?![0-9])/
          );
          if (idDigits && idDigits[1]) {
            const clean = repairNumericRef(idDigits[1]);
            if (clean.length >= 11 && clean.length <= 16 && !/^91[6-9][0-9]{9}$/.test(clean)) {
              utrNumber = clean;
              upiRefNumber = clean;
              break;
            }
          }
        }
      }
    }

    // Priority 4: Standalone 12-digit numeric fallback (excluding phones & bank A/C lines)
    if (!utrNumber) {
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        const prevLine = i > 0 ? lines[i - 1] : '';
        const prev2Line = i > 1 ? lines[i - 2] : '';
        if (
          /\b(?:a\/c|account|payment\s*from|payment\s*to|neft|rtgs|phone|mobile)\b/i.test(
            `${prev2Line} ${prevLine} ${line}`
          )
        ) {
          continue;
        }
        const m12 = line.match(
          /(?<![0-9])([0-9OoIl|]{4}[\s\-]?[0-9OoIl|]{4}[\s\-]?[0-9OoIl|]{4}|[0-9OoIl|]{12})(?![0-9])/
        );
        if (m12 && m12[1]) {
          const clean = repairNumericRef(m12[1]);
          if (/^91[6-9][0-9]{9}$/.test(clean) || /^[6-9][0-9]{9}$/.test(clean)) continue;
          if (clean.length === 12) {
            utrNumber = clean;
            upiRefNumber = clean;
            break;
          }
        }
      }
    }

    // =========================================================================
    // 5. TRANSACTION ID (PhonePe T..., GPay CICAg..., Order ID...)
    // =========================================================================
    const txnIdMatch = normalizedText.match(
      /\b(?:PhonePe\s*Transaction\s*ID|Google\s*transaction\s*ID|Transaction\s*ID|Txn\s*ID|Payment\s*ID|Order\s*ID|Transfer\s*ID)\s*[:#\-\s]*\n?\s*([A-Z]?[A-Za-z0-9_-]{8,36})\b/i
    );
    if (
      txnIdMatch &&
      txnIdMatch[1] &&
      !/^(?:date|time|status|amount|details|successful|completed|failed)$/i.test(
        txnIdMatch[1]
      )
    ) {
      transactionId = txnIdMatch[1].trim();
      if (!utrNumber && /[0-9]{4,}/.test(transactionId)) {
        utrNumber = transactionId;
        upiRefNumber = transactionId;
      }
    } else if (utrNumber) {
      transactionId = `TXN-${utrNumber}`;
    }

    // =========================================================================
    // 6. UPI ID (VPA)
    // =========================================================================
    const unwrappedForUpi = normalizedText.replace(/\n\s*@/g, '@');
    const upiMatches = unwrappedForUpi.matchAll(
      /\b([a-zA-Z0-9.\-_]{2,64}@[a-zA-Z]{2,32})\b/g
    );
    for (const uMatch of upiMatches) {
      const candidateVpa = uMatch[1].trim();
      if (/@(?:gmail|yahoo|outlook|hotmail|icloud|protonmail)\./i.test(candidateVpa)) {
        continue;
      }
      upiId = candidateVpa;
      break;
    }

    // =========================================================================
    // 7. RECEIVER & SENDER NAME
    // =========================================================================
    const receivedByMatch = normalizedText.match(
      /(?:Payment\s*received\s*by|Payment\s*should\s*now\s*be\s*in)\s+([A-Za-z][A-Za-z\s.&]{2,45}?)(?:'s\s+bank|\n\n|Hide\s+details|$)/i
    );
    if (receivedByMatch && receivedByMatch[1]) {
      receiverName = receivedByMatch[1].replace(/\s+/g, ' ').trim();
    }

    const initiatedByMatch = normalizedText.match(
      /(?:Payment\s*initiated\s*by)\s+([A-Za-z][A-Za-z\s.&]{2,40}?)(?:\n\n|Payment\s*transferred|$)/i
    );
    if (initiatedByMatch && initiatedByMatch[1]) {
      senderName = initiatedByMatch[1].replace(/\s+/g, ' ').trim();
    }

    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const nextLine = i < lines.length - 1 ? lines[i + 1] : '';

      if (!receiverName) {
        const recSame = line.match(
          /^(?:Paid\s*to|To|Banking\s*Name|Transfer(?:red)?\s*to|Biller(?:\s*Name)?|Merchant)\s*[:\-]\s*([A-Za-z][A-Za-z0-9\s.&]{2,38})$/i
        );
        if (recSame && recSame[1]) {
          receiverName = recSame[1].replace(/[•·]+$/, '').trim();
        } else if (
          /^(?:Paid\s*to|To|Banking\s*Name|Transfer(?:red)?\s*to)\s*[:\-]?$/i.test(line) &&
          nextLine &&
          /^[A-Za-z][A-Za-z0-9\s.&]{2,38}$/.test(nextLine)
        ) {
          receiverName = nextLine.trim();
        }
      }

      if (!senderName) {
        const sendSame = line.match(
          /^(?:From|Sent\s*by|Paid\s*by|Sender|Received\s*from|Customer\s*Name)\s*[:\-]\s*([A-Za-z][A-Za-z0-9\s.&]{2,38})$/i
        );
        if (sendSame && sendSame[1]) {
          senderName = sendSame[1].trim();
        } else if (
          /^(?:From|Sent\s*by|Paid\s*by|Sender)\s*[:\-]?$/i.test(line) &&
          nextLine &&
          /^[A-Za-z][A-Za-z0-9\s.&]{2,38}$/.test(nextLine)
        ) {
          senderName = nextLine.trim();
        }
      }
    }

    // =========================================================================
    // 8. DATE & TIME
    // =========================================================================
    const datePatterns = [
      /\b(\d{1,2}(?:st|nd|rd|th)?[\s\-]+(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?),?[\s\-]+'?\d{2,4})\b/i,
      /\b((?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2}(?:st|nd|rd|th)?,?\s+'?\d{2,4})\b/i,
      /\b(\d{1,2}[\/\-]\d{1,2}[\/\-]\d{2,4})\b/,
      /\b(\d{4}[\/\-]\d{1,2}[\/\-]\d{1,2})\b/,
    ];
    for (const dp of datePatterns) {
      const dm = normalizedText.match(dp);
      if (dm && dm[1]) {
        transactionDate = dm[1].trim();
        break;
      }
    }

    const timeMatch = normalizedText.match(
      /\b(\d{1,2}:\d{2}(?::\d{2})?\s*(?:AM|PM|am|pm))\b/
    );
    if (timeMatch && timeMatch[1]) {
      transactionTime = timeMatch[1].trim();
    }

    // =========================================================================
    // 9. BANK DETAILS
    // =========================================================================
    const bankMatch = normalizedText.match(
      /\b((?:State\s*Bank\s*of\s*India|SBI|HDFC\s*Bank|ICICI\s*Bank|Axis\s*Bank|Kotak\s*Mahindra(?:\s*Bank)?|Punjab\s*National\s*Bank|PNB|Bank\s*of\s*Baroda|BOB|Canara\s*Bank|Union\s*Bank|Yes\s*Bank|IndusInd\s*Bank|IDFC\s*First\s*Bank|Federal\s*Bank|Bank\s*of\s*India|Paytm\s*Payments\s*Bank|Airtel\s*Payments\s*Bank)(?:\s*[-–]?\s*(?:A\/C|Account|XX|X{2,}|\*{2,})?)?(?:\s*[0-9]{4})?)\b/i
    );
    if (bankMatch && bankMatch[1]) {
      bankDetails = bankMatch[1].trim();
    }

    // =========================================================================
    // 10. CONFIDENCE SCORE
    // =========================================================================
    let confidencePoints = 0;
    const missingFields: string[] = [];

    if (amountPaise !== null) confidencePoints += 35;
    else missingFields.push('Transaction Amount');

    if (utrNumber !== null) confidencePoints += 30;
    else missingFields.push('UTR / Reference Number');

    if (paymentStatus !== null) confidencePoints += 10;
    if (receiverName !== null || senderName !== null) confidencePoints += 10;
    if (transactionDate !== null || transactionTime !== null) confidencePoints += 10;
    if (paymentAppName !== null || upiId !== null) confidencePoints += 5;

    const ocrConfidence = Math.min(100, confidencePoints);
    const isComplete = amountPaise !== null && utrNumber !== null;

    return {
      amountPaise,
      amountFormatted,
      senderName,
      receiverName,
      transactionDate,
      transactionTime,
      utrNumber,
      upiRefNumber,
      transactionId,
      paymentStatus,
      upiId,
      paymentAppName,
      bankDetails,
      ocrConfidence,
      rawText: normalizedText,
      isComplete,
      missingFields,
      amountScore: bestAmountScore,
      hasExplicitCurrency,
    };
  },

  /**
   * Checks if screenshot or UTR reference has already been submitted locally.
   */
  checkDuplicate(
    screenshotHash: string,
    utrNumber: string | null,
    transactions: Transaction[]
  ): {
    isDuplicate: boolean;
    duplicateReason?: string;
    duplicateType?: 'hash' | 'utr';
    existingTransactionId?: string;
  } {
    if (screenshotHash) {
      const matchHash = transactions.find(
        (t) => t.screenshotHash === screenshotHash
      );
      if (matchHash) {
        return {
          isDuplicate: true,
          duplicateReason:
            'This payment screenshot has already been submitted.',
          duplicateType: 'hash',
          existingTransactionId: matchHash.id,
        };
      }
    }

    if (utrNumber && utrNumber.trim()) {
      const cleanUtr = utrNumber.trim();
      const matchUtr = transactions.find(
        (t) => t.utrNumber === cleanUtr && t.status !== 'rejected'
      );
      if (matchUtr) {
        return {
          isDuplicate: true,
          duplicateReason: 'This transaction reference already exists.',
          duplicateType: 'utr',
          existingTransactionId: matchUtr.id,
        };
      }
    }

    return { isDuplicate: false };
  },

  /**
   * Multi-Engine High-Reliability OCR Pipeline:
   * 1. Normalizes large PNG/camera images into a crisp <=1200px JPEG cache file (<400KB).
   * 2. Runs Native ML Kit with spatial row reconstruction & Hero font-size detection.
   * 3. Whenever explicit ₹ currency or UTR isn't confirmed by ML Kit alone, ALSO runs
   *    server-side/cloud dual-engine OCR and merges strongest detections.
   */
  async processScreenshot(
    imageUri: string,
    knownBase64?: string | null,
    mimeType?: string | null
  ): Promise<{
    hash: string;
    extracted: ExtractedPaymentDetails;
    isDuplicateHash?: boolean;
    scanError?: string;
  }> {
    const cleanKnownBase64 = knownBase64
      ? knownBase64.replace(/^data:image\/[a-zA-Z0-9+.-]+;base64,/, '').trim()
      : '';

    let origBase64 = cleanKnownBase64;
    if (!origBase64 && imageUri) {
      try {
        origBase64 = await FileSystem.readAsStringAsync(imageUri, {
          encoding: FileSystem.EncodingType.Base64,
        });
      } catch (e) {
        console.warn('Could not read original image base64:', e);
      }
    }

    // Prepare normalized JPEG (guarantees ML Kit handles content:// URIs & OCR.space stays < 1024 KB)
    const normalizedImg = imageUri ? await prepareNormalizedJpeg(imageUri) : null;
    const uploadBase64 = normalizedImg?.base64 || origBase64;
    const mlKitUri = normalizedImg?.cacheUri || imageUri;

    let hash = '';
    if (origBase64) {
      hash = await Crypto.digestStringAsync(
        Crypto.CryptoDigestAlgorithm.SHA256,
        origBase64
      );
    } else if (uploadBase64) {
      hash = await Crypto.digestStringAsync(
        Crypto.CryptoDigestAlgorithm.SHA256,
        uploadBase64
      );
    } else {
      hash = await this.computeImageHash(imageUri);
    }

    // 1. Primary (APK / Dev Build): Native ML Kit with Spatial Block & Hero Font Height Analysis
    let mlKitParsed: ExtractedPaymentDetails | null = null;
    try {
      if (NativeTextRecognition && typeof NativeTextRecognition.recognize === 'function') {
        let result = await NativeTextRecognition.recognize(mlKitUri);
        if ((!result || !result.text?.trim()) && mlKitUri !== imageUri) {
          result = await NativeTextRecognition.recognize(imageUri);
        }
        // Fallback to Devanagari script if Latin returned nothing
        if ((!result || !result.text?.trim()) && TextRecognitionScriptEnum?.DEVANAGARI) {
          result = await NativeTextRecognition.recognize(
            mlKitUri,
            TextRecognitionScriptEnum.DEVANAGARI
          );
        }

        if (result && (result.text?.trim() || result.blocks?.length)) {
          const layout = extractSpatialLayout(result.blocks || []);
          const rawParsed = result.text?.trim()
            ? this.parsePaymentText(result.text.trim(), layout.heroNumbers)
            : null;
          const spatialParsed = layout.spatialText
            ? this.parsePaymentText(layout.spatialText, layout.heroNumbers)
            : null;

          if (rawParsed && spatialParsed) {
            mlKitParsed = mergeExtracted(spatialParsed, rawParsed);
          } else {
            mlKitParsed = spatialParsed || rawParsed;
          }

          // Fast return ONLY when ML Kit clearly confirmed BOTH explicit ₹ amount AND UTR/TxnID
          if (
            mlKitParsed &&
            mlKitParsed.amountPaise !== null &&
            mlKitParsed.hasExplicitCurrency &&
            mlKitParsed.utrNumber !== null
          ) {
            return { hash, extracted: mlKitParsed };
          }
        }
      }
    } catch {
      // Fall through to Cloud OCR
    }

    // 2. Server-Side / Cloud Dual-Engine OCR (Reads stylized ₹ symbols and missing columns)
    if (uploadBase64) {
      const uploadFormat = normalizedImg
        ? { mime: 'image/jpeg', filetype: 'JPG' }
        : detectImageFormat(uploadBase64, mimeType || imageUri);

      try {
        const serverRes = await adminApi.scanReceiptOcr(uploadBase64, uploadFormat.mime);
        if (serverRes.success && serverRes.rawText) {
          const serverParsed = this.parsePaymentText(serverRes.rawText);
          const finalExtracted = mlKitParsed
            ? mergeExtracted(mlKitParsed, serverParsed)
            : serverParsed;
          return {
            hash: serverRes.hash || hash,
            extracted: finalExtracted,
            isDuplicateHash: Boolean(serverRes.isDuplicateHash),
          };
        } else if (serverRes.error) {
          console.warn('Server OCR returned error, trying direct fallback:', serverRes.error);
        }
      } catch (err) {
        console.warn('Server OCR unreachable, trying direct fallback:', err);
      }

      // 3. Direct Client Fallback (OCR.space Engine 2 -> Engine 1)
      const textEngine2 = await callOcrSpace(
        uploadBase64,
        uploadFormat.mime,
        uploadFormat.filetype,
        '2'
      );
      const parsedEngine2 = this.parsePaymentText(textEngine2);

      let merged = mlKitParsed ? mergeExtracted(mlKitParsed, parsedEngine2) : parsedEngine2;

      if (merged.amountPaise === null || merged.utrNumber === null || !merged.hasExplicitCurrency) {
        const textEngine1 = await callOcrSpace(
          uploadBase64,
          uploadFormat.mime,
          uploadFormat.filetype,
          '1'
        );
        const parsedEngine1 = this.parsePaymentText(textEngine1);
        merged = mergeExtracted(merged, parsedEngine1);
      }

      return {
        hash,
        extracted: merged,
        scanError: !merged.rawText
          ? 'Could not extract text from image. Please ensure screenshot is clear.'
          : undefined,
      };
    }

    if (mlKitParsed) {
      return { hash, extracted: mlKitParsed };
    }

    return {
      hash,
      extracted: this.parsePaymentText(''),
      scanError: 'Could not read image data from device.',
    };
  },
};
