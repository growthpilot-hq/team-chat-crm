// Which numbers one "Restart WhatsApp" tap covers. Never another company's:
// several companies share one database, and the helper reads it past the
// row-level rules.

export type Rest = (path: string) => Promise<unknown>;

export interface LinkedNumber {
  session_id: string;
  label: string | null;
  user_id: string;
}

/** A boss (`everyone`) gets their company's numbers; anyone else only their own. */
export async function restartTargets(db: Rest, requestedBy: string, everyone: boolean): Promise<LinkedNumber[]> {
  const [requester] = (await db(`profiles?user_id=eq.${requestedBy}&select=account_id`)) as { account_id: string }[];
  if (!requester?.account_id) return [];
  const own = everyone ? '' : `&user_id=eq.${requestedBy}`;
  return (await db(
    `team_numbers?account_id=eq.${requester.account_id}${own}&select=session_id,label,user_id`
  )) as LinkedNumber[];
}
