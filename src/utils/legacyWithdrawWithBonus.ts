/**
 * LEGACY BACKUP — Preserved per owner request ("આપણી પાસે જૂનો code રાખજે").
 *
 * Previous ClientWithdrawScreen calculation logic with Active Cycle Bonus deduction:
 * - If withdrawal >= total balance OR admin entered net cash (balance - activeBonus),
 *   it deducted activeBonusPaise from cash payout and matched the screenshot against netPayoutPaise.
 * - Replaced in current build with direct 1:1 Cash & Points withdrawal (no bonus cut).
 */
export function computeLegacyWithdrawWithBonus(params: {
  totalBalancePaise: number;
  activeBonusPaise: number;
  isBonusDeductedInCycle: boolean;
  lastDepositAmountPaise: number;
  requestedPaise: number;
}) {
  const {
    totalBalancePaise,
    activeBonusPaise: rawActiveBonus,
    isBonusDeductedInCycle,
    lastDepositAmountPaise,
    requestedPaise,
  } = params;

  const inferredBonus =
    !isBonusDeductedInCycle &&
    Boolean(lastDepositAmountPaise) &&
    totalBalancePaise > (lastDepositAmountPaise || 0)
      ? totalBalancePaise - (lastDepositAmountPaise || 0)
      : 0;
  const activeBonusPaise = rawActiveBonus > 0 ? rawActiveBonus : inferredBonus;
  const hasActiveBonus = activeBonusPaise > 0 && !isBonusDeductedInCycle;

  const fullCashoutNetCashPaise = hasActiveBonus
    ? Math.max(0, totalBalancePaise - activeBonusPaise)
    : totalBalancePaise;

  const isWithdrawalAtOrOverBalance = requestedPaise > 0 && requestedPaise >= totalBalancePaise;
  const isEnteredNetCashForFullCashout =
    hasActiveBonus &&
    requestedPaise > 0 &&
    Math.abs(requestedPaise - fullCashoutNetCashPaise) <= 100 &&
    fullCashoutNetCashPaise < totalBalancePaise;

  const effectiveDebitPointsPaise = isEnteredNetCashForFullCashout
    ? totalBalancePaise
    : requestedPaise;

  const isBonusDeductionTriggered =
    hasActiveBonus && (isWithdrawalAtOrOverBalance || isEnteredNetCashForFullCashout);

  const bonusExcludedPaise = isBonusDeductionTriggered ? activeBonusPaise : 0;
  const netPayoutPaise = Math.max(0, effectiveDebitPointsPaise - bonusExcludedPaise);

  return {
    activeBonusPaise,
    hasActiveBonus,
    fullCashoutNetCashPaise,
    isEnteredNetCashForFullCashout,
    effectiveDebitPointsPaise,
    isBonusDeductionTriggered,
    bonusExcludedPaise,
    netPayoutPaise,
  };
}
