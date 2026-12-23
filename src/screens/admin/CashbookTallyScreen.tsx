import React, { useState, useEffect, useMemo } from 'react';
import {
  View,
  Text,
  StyleSheet,
  TouchableOpacity,
  TextInput,
  ScrollView,
  Modal,
  Alert,
} from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Ionicons } from '@expo/vector-icons';
import { colors } from '../../theme/colors';
import { ScreenContainer } from '../../components/common/ScreenContainer';
import { Header } from '../../components/common/Header';

const TALLY_STORAGE_KEY = '@vf_wallet_cashbook_tally_v1';

interface TallyEntry {
  id: string;
  amount: number;
  createdAt: number;
}

const formatNum = (val: number) => {
  if (!val) return '0';
  return Number.isInteger(val)
    ? val.toLocaleString('en-IN')
    : val.toLocaleString('en-IN', { maximumFractionDigits: 2 });
};

/**
 * Parses single or batch space/comma/newline separated numbers like "20 30 40 50"
 */
const parseNumericEntries = (raw: string): number[] => {
  return raw
    .split(/[\s,\n+]+/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => parseFloat(part))
    .filter((num) => !isNaN(num) && num > 0);
};

export const CashbookTallyScreen = () => {
  const [depositItems, setDepositItems] = useState<TallyEntry[]>([]);
  const [withdrawItems, setWithdrawItems] = useState<TallyEntry[]>([]);
  const [depositInput, setDepositInput] = useState('');
  const [withdrawInput, setWithdrawInput] = useState('');
  const [bigScreenVisible, setBigScreenVisible] = useState(false);

  // Load persisted tally entries on mount
  useEffect(() => {
    (async () => {
      try {
        const saved = await AsyncStorage.getItem(TALLY_STORAGE_KEY);
        if (saved) {
          const parsed = JSON.parse(saved);
          if (Array.isArray(parsed.depositItems)) setDepositItems(parsed.depositItems);
          if (Array.isArray(parsed.withdrawItems)) setWithdrawItems(parsed.withdrawItems);
        }
      } catch (e) {
        console.warn('Could not load saved tally:', e);
      }
    })();
  }, []);

  // Auto-save whenever entries change
  useEffect(() => {
    AsyncStorage.setItem(
      TALLY_STORAGE_KEY,
      JSON.stringify({ depositItems, withdrawItems })
    ).catch(() => {});
  }, [depositItems, withdrawItems]);

  const depositTotal = useMemo(
    () => depositItems.reduce((sum, item) => sum + item.amount, 0),
    [depositItems]
  );

  const withdrawTotal = useMemo(
    () => withdrawItems.reduce((sum, item) => sum + item.amount, 0),
    [withdrawItems]
  );

  const netTotal = depositTotal - withdrawTotal;

  const handleAddDeposit = () => {
    const nums = parseNumericEntries(depositInput);
    if (nums.length === 0) return;
    const now = Date.now();
    const newEntries: TallyEntry[] = nums.map((amount, idx) => ({
      id: `dep_${now}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
      amount,
      createdAt: now,
    }));
    setDepositItems((prev) => [...prev, ...newEntries]);
    setDepositInput('');
  };

  const handleAddWithdraw = () => {
    const nums = parseNumericEntries(withdrawInput);
    if (nums.length === 0) return;
    const now = Date.now();
    const newEntries: TallyEntry[] = nums.map((amount, idx) => ({
      id: `wdr_${now}_${idx}_${Math.random().toString(36).slice(2, 6)}`,
      amount,
      createdAt: now,
    }));
    setWithdrawItems((prev) => [...prev, ...newEntries]);
    setWithdrawInput('');
  };

  const handleRemoveDeposit = (id: string) => {
    setDepositItems((prev) => prev.filter((item) => item.id !== id));
  };

  const handleRemoveWithdraw = (id: string) => {
    setWithdrawItems((prev) => prev.filter((item) => item.id !== id));
  };

  const handleClearAll = () => {
    if (depositItems.length === 0 && withdrawItems.length === 0) return;
    Alert.alert(
      'Clear Cashbook Tally?',
      'Remove all Deposit and Withdraw numbers from the tally sheet?',
      [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Clear All',
          style: 'destructive',
          onPress: () => {
            setDepositItems([]);
            setWithdrawItems([]);
            setDepositInput('');
            setWithdrawInput('');
          },
        },
      ]
    );
  };

  return (
    <ScreenContainer scrollable backgroundColor={colors.background}>
      <Header
        title="Cashbook Tally"
        subtitle="Quick Deposit vs Withdraw Calculator Sheet"
        showBack
        rightAction={
          <TouchableOpacity
            style={styles.clearIconBtn}
            onPress={handleClearAll}
            activeOpacity={0.75}
          >
            <Ionicons name="trash-outline" size={18} color={colors.danger} />
            <Text style={styles.clearIconText}>Clear</Text>
          </TouchableOpacity>
        }
      />

      <View style={styles.content}>
        {/* Big Summary Total Card */}
        <View
          style={[
            styles.grandTotalCard,
            netTotal < 0 && styles.grandTotalCardNegative,
          ]}
        >
          <View style={styles.grandTotalHeader}>
            <View>
              <Text style={styles.grandTotalLabel}>NET TALLY TOTAL</Text>
              <Text style={styles.grandTotalFormula}>Total Deposit - Total Withdraw</Text>
            </View>
            <TouchableOpacity
              style={styles.bigScreenBtn}
              onPress={() => setBigScreenVisible(true)}
              activeOpacity={0.8}
            >
              <Ionicons name="expand-outline" size={16} color={colors.primary} />
              <Text style={styles.bigScreenBtnText}>Big View</Text>
            </TouchableOpacity>
          </View>

          <Text
            style={[
              styles.grandNetValue,
              netTotal < 0 && { color: '#DC2626' },
            ]}
          >
            {netTotal < 0 ? '-' : ''}₹{formatNum(Math.abs(netTotal))}
          </Text>

          <View style={styles.splitTotalsRow}>
            <View style={[styles.splitTotalBox, { backgroundColor: '#DCFCE7' }]}>
              <Text style={[styles.splitTotalLabel, { color: '#166534' }]}>
                DEPOSIT ({depositItems.length})
              </Text>
              <Text style={[styles.splitTotalValue, { color: '#15803D' }]}>
                ₹{formatNum(depositTotal)}
              </Text>
            </View>

            <View style={[styles.splitTotalBox, { backgroundColor: '#FEE2E2' }]}>
              <Text style={[styles.splitTotalLabel, { color: '#991B1B' }]}>
                WITHDRAW ({withdrawItems.length})
              </Text>
              <Text style={[styles.splitTotalValue, { color: '#DC2626' }]}>
                ₹{formatNum(withdrawTotal)}
              </Text>
            </View>
          </View>
        </View>

        <Text style={styles.helperHint}>
          Tip: Enter one number or multiple separated by space (e.g. "20 30 40 50") and tap +
        </Text>

        {/* Two-Column Tally Sheet: Deposit (Left) & Withdraw (Right) */}
        <View style={styles.columnsRow}>
          {/* Left Column: DEPOSIT */}
          <View style={[styles.columnCard, styles.depositColBorder]}>
            <View style={[styles.colHeader, { backgroundColor: '#DCFCE7' }]}>
              <Ionicons name="arrow-down-circle" size={18} color="#15803D" />
              <Text style={[styles.colTitle, { color: '#166534' }]}>DEPOSIT (+)</Text>
            </View>

            <View style={styles.colInputRow}>
              <TextInput
                style={styles.colInput}
                placeholder="20, 30..."
                placeholderTextColor={colors.textLight}
                keyboardType="numbers-and-punctuation"
                returnKeyType="done"
                value={depositInput}
                onChangeText={setDepositInput}
                onSubmitEditing={handleAddDeposit}
              />
              <TouchableOpacity
                style={[styles.colAddBtn, { backgroundColor: '#16A34A' }]}
                onPress={handleAddDeposit}
                activeOpacity={0.8}
              >
                <Ionicons name="add" size={20} color={colors.white} />
              </TouchableOpacity>
            </View>

            <ScrollView
              style={styles.entriesScroll}
              nestedScrollEnabled
              showsVerticalScrollIndicator
            >
              {depositItems.length === 0 ? (
                <Text style={styles.emptyColText}>No deposit numbers yet</Text>
              ) : (
                depositItems.map((item, idx) => (
                  <View key={item.id} style={styles.entryRow}>
                    <Text style={styles.entryIdx}>{idx + 1}.</Text>
                    <Text style={[styles.entryAmt, { color: '#15803D' }]}>
                      {formatNum(item.amount)}
                    </Text>
                    <TouchableOpacity
                      onPress={() => handleRemoveDeposit(item.id)}
                      hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                    >
                      <Ionicons name="close-circle" size={16} color={colors.textMuted} />
                    </TouchableOpacity>
                  </View>
                ))
              )}
            </ScrollView>

            <View style={[styles.colFooter, { borderTopColor: '#BBF7D0' }]}>
              <Text style={styles.colFooterLabel}>Total Deposit</Text>
              <Text style={[styles.colFooterVal, { color: '#15803D' }]}>
                ₹{formatNum(depositTotal)}
              </Text>
            </View>
          </View>

          {/* Right Column: WITHDRAW */}
          <View style={[styles.columnCard, styles.withdrawColBorder]}>
            <View style={[styles.colHeader, { backgroundColor: '#FEE2E2' }]}>
              <Ionicons name="arrow-up-circle" size={18} color="#DC2626" />
              <Text style={[styles.colTitle, { color: '#991B1B' }]}>WITHDRAW (-)</Text>
            </View>

            <View style={styles.colInputRow}>
              <TextInput
                style={styles.colInput}
                placeholder="10, 15..."
                placeholderTextColor={colors.textLight}
                keyboardType="numbers-and-punctuation"
                returnKeyType="done"
                value={withdrawInput}
                onChangeText={setWithdrawInput}
                onSubmitEditing={handleAddWithdraw}
              />
              <TouchableOpacity
                style={[styles.colAddBtn, { backgroundColor: '#DC2626' }]}
                onPress={handleAddWithdraw}
                activeOpacity={0.8}
              >
                <Ionicons name="add" size={20} color={colors.white} />
              </TouchableOpacity>
            </View>

            <ScrollView
              style={styles.entriesScroll}
              nestedScrollEnabled
              showsVerticalScrollIndicator
            >
              {withdrawItems.length === 0 ? (
                <Text style={styles.emptyColText}>No withdraw numbers yet</Text>
              ) : (
                withdrawItems.map((item, idx) => (
                  <View key={item.id} style={styles.entryRow}>
                    <Text style={styles.entryIdx}>{idx + 1}.</Text>
                    <Text style={[styles.entryAmt, { color: '#DC2626' }]}>
                      {formatNum(item.amount)}
                    </Text>
                    <TouchableOpacity
                      onPress={() => handleRemoveWithdraw(item.id)}
                      hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
                    >
                      <Ionicons name="close-circle" size={16} color={colors.textMuted} />
                    </TouchableOpacity>
                  </View>
                ))
              )}
            </ScrollView>

            <View style={[styles.colFooter, { borderTopColor: '#FECACA' }]}>
              <Text style={styles.colFooterLabel}>Total Withdraw</Text>
              <Text style={[styles.colFooterVal, { color: '#DC2626' }]}>
                ₹{formatNum(withdrawTotal)}
              </Text>
            </View>
          </View>
        </View>
      </View>

      {/* Big Screen Fullscreen Totals Modal */}
      <Modal
        visible={bigScreenVisible}
        animationType="fade"
        transparent={false}
        onRequestClose={() => setBigScreenVisible(false)}
      >
        <View style={styles.bigModalContainer}>
          <View style={styles.bigModalTopBar}>
            <Text style={styles.bigModalHeaderTitle}>Cashbook Tally Total</Text>
            <TouchableOpacity
              style={styles.bigModalCloseBtn}
              onPress={() => setBigScreenVisible(false)}
            >
              <Ionicons name="close" size={24} color={colors.white} />
            </TouchableOpacity>
          </View>

          <View style={styles.bigModalCenter}>
            <View style={[styles.bigStatBox, { backgroundColor: '#14532D', borderColor: '#22C55E' }]}>
              <Text style={styles.bigStatLabel}>TOTAL DEPOSIT ({depositItems.length} entries)</Text>
              <Text style={[styles.bigStatNumber, { color: '#86EFAC' }]}>
                + ₹{formatNum(depositTotal)}
              </Text>
            </View>

            <View style={[styles.bigStatBox, { backgroundColor: '#7F1D1D', borderColor: '#EF4444' }]}>
              <Text style={styles.bigStatLabel}>TOTAL WITHDRAW ({withdrawItems.length} entries)</Text>
              <Text style={[styles.bigStatNumber, { color: '#FCA5A5' }]}>
                - ₹{formatNum(withdrawTotal)}
              </Text>
            </View>

            <View
              style={[
                styles.bigNetBox,
                netTotal >= 0
                  ? { backgroundColor: '#0F172A', borderColor: '#38BDF8' }
                  : { backgroundColor: '#450A0A', borderColor: '#F87171' },
              ]}
            >
              <Text style={styles.bigNetLabel}>FINAL NET TOTAL (DEPOSIT - WITHDRAW)</Text>
              <Text
                style={[
                  styles.bigNetNumber,
                  { color: netTotal >= 0 ? '#38BDF8' : '#FCA5A5' },
                ]}
                adjustsFontSizeToFit
                numberOfLines={1}
              >
                {netTotal < 0 ? '-' : ''}₹{formatNum(Math.abs(netTotal))}
              </Text>
            </View>
          </View>
        </View>
      </Modal>
    </ScreenContainer>
  );
};

const styles = StyleSheet.create({
  content: {
    paddingHorizontal: 14,
    paddingBottom: 28,
  },
  clearIconBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FEE2E2',
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 10,
    gap: 4,
  },
  clearIconText: {
    fontSize: 12,
    fontWeight: '700',
    color: colors.danger,
  },
  grandTotalCard: {
    backgroundColor: '#F0FDF4',
    borderRadius: 20,
    padding: 16,
    marginBottom: 10,
    borderWidth: 1.5,
    borderColor: '#86EFAC',
  },
  grandTotalCardNegative: {
    backgroundColor: '#FEF2F2',
    borderColor: '#FCA5A5',
  },
  grandTotalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  grandTotalLabel: {
    fontSize: 12,
    fontWeight: '800',
    color: colors.textSecondary,
    letterSpacing: 0.6,
  },
  grandTotalFormula: {
    fontSize: 11,
    color: colors.textMuted,
    marginTop: 1,
  },
  bigScreenBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    backgroundColor: colors.white,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: colors.cardBorder,
  },
  bigScreenBtnText: {
    fontSize: 12,
    fontWeight: '700',
    color: colors.primary,
  },
  grandNetValue: {
    fontSize: 34,
    fontWeight: '900',
    color: '#15803D',
    marginVertical: 8,
  },
  splitTotalsRow: {
    flexDirection: 'row',
    gap: 10,
  },
  splitTotalBox: {
    flex: 1,
    borderRadius: 12,
    padding: 10,
  },
  splitTotalLabel: {
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  splitTotalValue: {
    fontSize: 17,
    fontWeight: '800',
    marginTop: 2,
  },
  helperHint: {
    fontSize: 11,
    color: colors.textMuted,
    textAlign: 'center',
    marginBottom: 10,
  },
  columnsRow: {
    flexDirection: 'row',
    gap: 10,
    alignItems: 'stretch',
  },
  columnCard: {
    flex: 1,
    backgroundColor: colors.white,
    borderRadius: 16,
    borderWidth: 1.2,
    overflow: 'hidden',
    minHeight: 340,
    maxHeight: 480,
  },
  depositColBorder: {
    borderColor: '#86EFAC',
  },
  withdrawColBorder: {
    borderColor: '#FCA5A5',
  },
  colHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    gap: 6,
  },
  colTitle: {
    fontSize: 12,
    fontWeight: '800',
    letterSpacing: 0.4,
  },
  colInputRow: {
    flexDirection: 'row',
    padding: 8,
    gap: 6,
    borderBottomWidth: 1,
    borderBottomColor: colors.divider,
  },
  colInput: {
    flex: 1,
    backgroundColor: '#F8FAFC',
    borderWidth: 1,
    borderColor: '#E2E8F0',
    borderRadius: 10,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 14,
    fontWeight: '700',
    color: colors.text,
  },
  colAddBtn: {
    width: 38,
    height: 38,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
  },
  entriesScroll: {
    flex: 1,
    paddingHorizontal: 10,
    paddingVertical: 6,
  },
  emptyColText: {
    fontSize: 11,
    color: colors.textLight,
    textAlign: 'center',
    marginTop: 28,
  },
  entryRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 7,
    borderBottomWidth: 1,
    borderBottomColor: '#F1F5F9',
    gap: 6,
  },
  entryIdx: {
    fontSize: 11,
    color: colors.textMuted,
    width: 22,
  },
  entryAmt: {
    flex: 1,
    fontSize: 15,
    fontWeight: '700',
  },
  colFooter: {
    borderTopWidth: 1.5,
    paddingHorizontal: 10,
    paddingVertical: 10,
    backgroundColor: '#F8FAFC',
  },
  colFooterLabel: {
    fontSize: 10,
    fontWeight: '700',
    color: colors.textSecondary,
    textTransform: 'uppercase',
  },
  colFooterVal: {
    fontSize: 16,
    fontWeight: '800',
    marginTop: 2,
  },
  bigModalContainer: {
    flex: 1,
    backgroundColor: '#0B1120',
    paddingHorizontal: 20,
    paddingTop: 48,
    paddingBottom: 32,
  },
  bigModalTopBar: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 24,
  },
  bigModalHeaderTitle: {
    fontSize: 20,
    fontWeight: '800',
    color: colors.white,
  },
  bigModalCloseBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: 'rgba(255,255,255,0.15)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  bigModalCenter: {
    flex: 1,
    justifyContent: 'center',
    gap: 18,
  },
  bigStatBox: {
    borderRadius: 20,
    padding: 22,
    borderWidth: 1.5,
  },
  bigStatLabel: {
    fontSize: 13,
    fontWeight: '800',
    color: 'rgba(255,255,255,0.8)',
    letterSpacing: 0.7,
  },
  bigStatNumber: {
    fontSize: 38,
    fontWeight: '900',
    marginTop: 6,
  },
  bigNetBox: {
    borderRadius: 24,
    padding: 26,
    borderWidth: 2,
    marginTop: 8,
  },
  bigNetLabel: {
    fontSize: 13,
    fontWeight: '800',
    color: 'rgba(255,255,255,0.75)',
    letterSpacing: 0.8,
  },
  bigNetNumber: {
    fontSize: 48,
    fontWeight: '900',
    marginTop: 8,
  },
});

export default CashbookTallyScreen;
