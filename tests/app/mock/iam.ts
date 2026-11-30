/** Stand-in for @dynatrace-sdk/client-iam: the account's users are window.__people. */
interface User {
  uid: string;
  email: string;
  name?: string;
  surname?: string;
}
declare global {
  interface Window {
    __people: User[];
  }
}
export const usersAndGroupsClient = {
  async getActiveUsersForOrganizationalLevel(config: { levelType: string; levelId: string; partialString?: string; uuid?: string[]; pageSize?: number }) {
    const all = window.__people ?? [];
    const q = (config.partialString ?? "").toLowerCase();
    const results = all.filter(
      (u) => (config.uuid ?? []).includes(u.uid) || (q && (u.email.toLowerCase().includes(q) || `${u.name} ${u.surname}`.toLowerCase().startsWith(q) || `${u.surname} ${u.name}`.toLowerCase().startsWith(q))),
    );
    return { results: results.slice(0, config.pageSize ?? 1000), totalCount: results.length };
  },
};
