/** Stand-in for @dynatrace-sdk/client-query: answers each Footprints query with test data from window.__dt. */
declare global {
  interface Window {
    __dt: { rows: (query: string) => unknown[]; queries: string[] };
  }
}
export const queryExecutionClient = {
  async queryExecute(config: { body: { query: string } }) {
    window.__dt.queries.push(config.body.query);
    await new Promise((r) => setTimeout(r, 30));
    return { state: "SUCCEEDED", result: { records: window.__dt.rows(config.body.query) } };
  },
  async queryPoll() {
    throw new Error("not used");
  },
};

// Names other Dynatrace packages import from the real module (the timeframe
// selector pulls in @dynatrace-sdk/react-hooks); Footprints does not use them.
export const QueryState = { NOT_STARTED: "NOT_STARTED", RUNNING: "RUNNING", SUCCEEDED: "SUCCEEDED", RESULT_GONE: "RESULT_GONE", CANCELLED: "CANCELLED", FAILED: "FAILED" };
export class QueryExecutionClient {}
export const queryAssistanceClient = {};
export const isErrorEnvelopeError = () => false;
