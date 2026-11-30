export type RandomPreference = "ANYWHERE" | "SAME_STATE";

export function isRandomCandidateCompatible(
  requesterPreference: RandomPreference,
  candidatePreference: RandomPreference,
  requesterState: string | null,
  candidateState: string | null,
  previouslyMatched: boolean,
) {
  if (previouslyMatched) return false;
  const normalizedRequesterState = requesterState?.trim().toLowerCase() || null;
  const normalizedCandidateState = candidateState?.trim().toLowerCase() || null;
  const sameState = normalizedRequesterState !== null &&
    normalizedRequesterState === normalizedCandidateState;
  return (requesterPreference === "ANYWHERE" || sameState) &&
    (candidatePreference === "ANYWHERE" || sameState);
}
