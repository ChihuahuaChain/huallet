import { useBalances } from "@/hooks/queries";
import type { ChainStaking } from "@/hooks/useStakingOverview";
import { useT } from "@/i18n";
import { stakeCurrencyOf } from "@/lib/chains/types";
import { buildClaimRestake } from "@/lib/cosmos/restake";
import { usePostQuantum } from "@/state/wallet";
import { requestTx } from "./TxModal";
import { Button } from "./ui";

/** Claims a chain's rewards and delegates them back to the validators they came from. */
export function RestakeRewardsButton({ staking: s, variant }: { staking: ChainStaking; variant?: "primary" | "secondary" }) {
  const t = useT();
  const balances = useBalances(s.chain, s.address);
  const postQuantum = usePostQuantum();
  const denom = stakeCurrencyOf(s.chain).coinMinimalDenom;
  const available = balances.data?.find((b) => b.denom === denom)?.amount ?? 0n;
  const built = s.address && balances.data ? buildClaimRestake(s.chain, s.address, s.validatorRewards, available, postQuantum) : undefined;

  return (
    <Button
      size="sm"
      variant={variant}
      disabled={!built?.msgs.length}
      onClick={() => built && requestTx({ chain: s.chain, title: t("stake.claimRestakeTitle", { chain: s.chain.chainName }), msgs: built.msgs, credit: built.credit })}
    >
      {t("stake.claimRestake")}
    </Button>
  );
}
