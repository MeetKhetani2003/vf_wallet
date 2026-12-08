/**
 * LEGACY BACKUP — Preserved per owner request ("આપણી પાસે જૂનો code રાખજે").
 *
 * This file preserves the previous Points & Cycle Bonus Deduction withdrawal logic
 * (where withdrawing >= balance or full cashout deducted the client's active bonus
 * from cash payout). It is NOT mounted in active routes; kept safely for reference
 * or future restoration if needed.
 */
import { Response } from 'express';
import prisma from '../utils/prisma';
import { AuthenticatedRequest } from '../middleware/auth';
import { TransactionType, TransactionStatus } from '@prisma/client';
import { isClientRole } from '../utils/permissions';

export const legacyCreateClientWithdrawalWithBonus = async (
  req: AuthenticatedRequest,
  res: Response
) => {
  if (!req.user) {
    return res.status(401).json({ success: false, error: 'Authentication required.' });
  }

  const { clientId } = req.params;
  const {
    amountPaise,
    amount,
    paymentApp,
    paymentMethod,
    upiId,
    bankDetails,
    notes,
    imageUrl,
    screenshotUri,
    imageHash,
  } = req.body;

  let parsedAmountPaise = Number(amountPaise);
  if (isNaN(parsedAmountPaise) || parsedAmountPaise <= 0) {
    if (amount !== undefined && !isNaN(Number(amount))) {
      parsedAmountPaise = Math.round(Number(amount) * 100);
    }
  }

  const client = await prisma.user.findUnique({ where: { id: clientId } });
  if (!client || !isClientRole(client.role) || client.isArchived) {
    return res.status(404).json({ success: false, error: 'Client not found.' });
  }

  const wasWithdrawalAlreadyDoneInCycle = Boolean(client.isBonusDeductedInCycle);
  const rawActiveBonus = client.activeBonusPaise || 0;
  const inferredBonus =
    !wasWithdrawalAlreadyDoneInCycle &&
    client.lastDepositAmountPaise &&
    client.totalBalancePaise > client.lastDepositAmountPaise
      ? client.totalBalancePaise - client.lastDepositAmountPaise
      : 0;
  const activeBonusPaise = rawActiveBonus > 0 ? rawActiveBonus : inferredBonus;

  const fullCashoutNetCashPaise = Math.max(0, client.totalBalancePaise - activeBonusPaise);
  const isEnteredNetCashForFullCashout =
    Boolean(req.body.isFullCashout) ||
    (activeBonusPaise > 0 &&
      !wasWithdrawalAlreadyDoneInCycle &&
      Math.abs(parsedAmountPaise - fullCashoutNetCashPaise) <= 100 &&
      fullCashoutNetCashPaise < client.totalBalancePaise);

  if (isEnteredNetCashForFullCashout && parsedAmountPaise < client.totalBalancePaise) {
    parsedAmountPaise = client.totalBalancePaise;
  }

  const previousCycleWithdrawn = client.cycleWithdrawnPaise || 0;
  const newCycleWithdrawn = previousCycleWithdrawn + parsedAmountPaise;

  let bonusExcludedPaise = 0;
  let isBonusDeductionTriggered = false;

  if (!wasWithdrawalAlreadyDoneInCycle) {
    if (
      (parsedAmountPaise >= client.totalBalancePaise || isEnteredNetCashForFullCashout) &&
      activeBonusPaise > 0
    ) {
      bonusExcludedPaise = activeBonusPaise;
      isBonusDeductionTriggered = true;
    }
  }

  const actualPayoutPaise = Math.max(0, parsedAmountPaise - bonusExcludedPaise);
  const newTotalBalancePaise = Math.max(0, client.totalBalancePaise - parsedAmountPaise);

  const paymentAppStr = upiId
    ? `UPI: ${upiId}`
    : bankDetails?.accountNumber
    ? `Bank: ${bankDetails.bankName || 'A/C'} (${bankDetails.accountNumber})`
    : paymentApp || paymentMethod || 'Direct Payout';

  const [transaction, updatedClient] = await prisma.$transaction([
    prisma.transaction.create({
      data: {
        userId: client.id,
        type: TransactionType.WITHDRAWAL,
        status: TransactionStatus.APPROVED,
        amountPaise: parsedAmountPaise,
        bonusPaise: bonusExcludedPaise,
        cashPaidPaise: actualPayoutPaise,
        withdrawablePaise: actualPayoutPaise,
        imageUrl: imageUrl || screenshotUri || null,
        imageHash: imageHash || null,
        paymentApp: paymentAppStr,
        rejectionReason: notes || null,
        processedByAdminId: req.user.userId,
        processedByName: req.user.name,
      },
    }),
    prisma.user.update({
      where: { id: client.id },
      data: {
        totalBalancePaise: newTotalBalancePaise,
        ...(isBonusDeductionTriggered
          ? { activeBonusPaise: 0, isBonusDeductedInCycle: true, cycleWithdrawnPaise: newCycleWithdrawn }
          : { cycleWithdrawnPaise: newCycleWithdrawn }),
      },
    }),
  ]);

  return res.status(201).json({ success: true, transaction, updatedClient });
};
