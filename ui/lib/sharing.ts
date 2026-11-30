/**
 * Sharing a snapshot with chosen people (direct shares of Dynatrace
 * documents), on top of sharing it with everyone (snapshots.ts, setSharing).
 *
 * People are found by name or email among the users of the environment's
 * account. A person gets read access to the snapshot and to its thumbnail;
 * like everyone else who is not the owner, they open it read-only.
 */
import { directSharesClient, type DirectShare } from "@dynatrace-sdk/client-document";
import { usersAndGroupsClient } from "@dynatrace-sdk/client-iam";
import { getEnvironmentId } from "@dynatrace-sdk/app-environment";

export interface Person {
  id: string;
  name: string;
  email: string;
}

function personOf(u: { uid: string; email: string; name?: string; surname?: string }): Person {
  return { id: u.uid, email: u.email, name: [u.name, u.surname].filter(Boolean).join(" ") || u.email };
}

/** People whose name starts with, or whose email contains, the text (3 characters at least). */
export async function findPeople(text: string): Promise<Person[]> {
  const q = text.trim();
  if (q.length < 3) return [];
  const res = await usersAndGroupsClient.getActiveUsersForOrganizationalLevel({ levelType: "environment", levelId: getEnvironmentId(), partialString: q, pageSize: 8 });
  return (res.results ?? []).map(personOf);
}

/** Names and emails of the given user ids (unknown ids are left out). */
export async function peopleByIds(ids: string[]): Promise<Person[]> {
  const out: Person[] = [];
  for (let i = 0; i < ids.length; i += 25) {
    const res = await usersAndGroupsClient.getActiveUsersForOrganizationalLevel({ levelType: "environment", levelId: getEnvironmentId(), uuid: ids.slice(i, i + 25) });
    out.push(...(res.results ?? []).map(personOf));
  }
  return out;
}

/** The document's read-only direct share, if it has one. */
async function readShareOf(documentId: string): Promise<DirectShare | null> {
  const res = await directSharesClient.listDirectShares({ filter: `documentId == '${documentId}'` });
  return res["direct-shares"].find((s) => !s.access.includes("write")) ?? null;
}

/** Ids of the people a document is shared with. */
export async function sharedWith(documentId: string): Promise<string[]> {
  const share = await readShareOf(documentId);
  if (!share) return [];
  const ids: string[] = [];
  let pageKey: string | undefined;
  do {
    const res = await directSharesClient.getDirectShareRecipients({ id: share.id, pageSize: 1000, pageKey });
    ids.push(...res.recipients.filter((r) => r.type === "user").map((r) => r.id));
    pageKey = res.nextPageKey;
  } while (pageKey);
  return ids;
}

/** Gives a person read access to the documents (the snapshot, then its thumbnail without a notification). */
export async function shareWithPerson(documentIds: string[], personId: string): Promise<void> {
  for (const [k, documentId] of documentIds.entries()) {
    const recipients = [{ id: personId, type: "user" }];
    const share = await readShareOf(documentId);
    if (share) await directSharesClient.addDirectShareRecipients({ id: share.id, body: { recipients }, sendNotification: k === 0 });
    else await directSharesClient.createDirectShare({ body: { documentId, access: "read", recipients } });
  }
}

/** Takes a person's access away. */
export async function unshareWithPerson(documentIds: string[], personId: string): Promise<void> {
  for (const documentId of documentIds) {
    const share = await readShareOf(documentId);
    if (share) await directSharesClient.removeDirectShareRecipients({ id: share.id, body: { ids: [personId] } });
  }
}

/** How many people each of the user's documents is shared with, by document id (best effort). */
export async function shareCounts(): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  let pageKey: string | undefined;
  do {
    const res = await directSharesClient.listDirectShares({ pageSize: 1000, pageKey });
    for (const s of res["direct-shares"]) out.set(s.documentId, (out.get(s.documentId) ?? 0) + s.userCount);
    pageKey = res.nextPageKey;
  } while (pageKey);
  return out;
}
