/**
 * Linear over its GraphQL API (https://linear.app/developers/graphql) with a personal API key
 * (Settings → Security & access → Personal API keys). Personal keys go in the Authorization header as is.
 * Reads, plus two writes used only when you allow them: a comment, and moving a ticket to its review state.
 */
import type { Ticket, TicketPage, TrackerProject, TrackerState, TrackerTeam } from "@agenters/shared";

const ENDPOINT = "https://api.linear.app/graphql";
const PAGE = 50;

export class LinearError extends Error {
  constructor(
    message: string,
    /** True when the key itself was refused. */
    readonly auth = false,
  ) {
    super(message);
  }
}

const ISSUE_FIELDS = `id identifier title description url priority priorityLabel branchName updatedAt
  state { id name type color } labels(first: 20) { nodes { name } } project { name } assignee { name }`;

interface RawIssue {
  id: string;
  identifier: string;
  title: string;
  description?: string | null;
  url?: string;
  priority?: number;
  priorityLabel?: string;
  branchName?: string;
  updatedAt?: string;
  state?: { id: string; name: string; type: string; color?: string } | null;
  labels?: { nodes: { name: string }[] };
  project?: { name: string } | null;
  assignee?: { name: string } | null;
}

function toTicket(i: RawIssue): Ticket {
  return {
    id: i.id,
    identifier: i.identifier,
    title: i.title,
    description: i.description ?? undefined,
    url: i.url,
    priority: i.priority,
    priorityLabel: i.priorityLabel,
    branchName: i.branchName || undefined,
    updatedAt: i.updatedAt,
    state: i.state ?? undefined,
    labels: (i.labels?.nodes ?? []).map((l) => l.name),
    project: i.project?.name,
    assignee: i.assignee?.name,
  };
}

export interface IssueQuery {
  teamId?: string;
  projectId?: string;
  stateId?: string;
  /** Words in the title, or an identifier ("ENG-12"). */
  q?: string;
  after?: string;
}

export class LinearClient {
  constructor(
    private apiKey: string,
    private fetchFn: typeof fetch = fetch,
  ) {}

  private async gql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    let r: Response;
    try {
      r = await this.fetchFn(ENDPOINT, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: this.apiKey },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(20_000),
      });
    } catch (e) {
      throw new LinearError(`Couldn't reach Linear: ${(e as Error).message}`);
    }
    const body = (await r.json().catch(() => ({}))) as { data?: T; errors?: { message: string; extensions?: { code?: string } }[] };
    const authFailed = r.status === 401 || body.errors?.some((e) => e.extensions?.code === "AUTHENTICATION_ERROR");
    if (authFailed) throw new LinearError("Linear refused the API key. Check it, or make a new one.", true);
    if (body.errors?.length) throw new LinearError(`Linear: ${body.errors.map((e) => e.message).join("; ")}`);
    if (!r.ok || !body.data) throw new LinearError(`Linear answered HTTP ${r.status}.`);
    return body.data;
  }

  /** Who the key belongs to (also checks the key). */
  async viewer(): Promise<{ id: string; name: string; organization?: string }> {
    const d = await this.gql<{ viewer: { id: string; name: string; organization?: { name: string } } }>(`query { viewer { id name organization { name } } }`);
    return { id: d.viewer.id, name: d.viewer.name, organization: d.viewer.organization?.name };
  }

  async teams(): Promise<TrackerTeam[]> {
    const d = await this.gql<{ teams: { nodes: TrackerTeam[] } }>(`query { teams(first: 100) { nodes { id key name } } }`);
    return d.teams.nodes.sort((a, b) => a.name.localeCompare(b.name));
  }

  /** A team's projects and workflow states (in board order). */
  async team(id: string): Promise<{ projects: TrackerProject[]; states: TrackerState[] }> {
    const d = await this.gql<{ team: { projects: { nodes: TrackerProject[] }; states: { nodes: TrackerState[] } } | null }>(
      `query($id: String!) { team(id: $id) { projects(first: 100) { nodes { id name } } states { nodes { id name type color position } } } }`,
      { id },
    );
    if (!d.team) throw new LinearError("No such team.");
    return { projects: d.team.projects.nodes.sort((a, b) => a.name.localeCompare(b.name)), states: d.team.states.nodes.sort((a, b) => a.position - b.position) };
  }

  async issues(q: IssueQuery): Promise<TicketPage> {
    const filter: Record<string, unknown> = {};
    if (q.teamId) filter.team = { id: { eq: q.teamId } };
    if (q.projectId) filter.project = { id: { eq: q.projectId } };
    if (q.stateId) filter.state = { id: { eq: q.stateId } };
    const text = q.q?.trim();
    if (text) {
      const ident = /^([A-Za-z][A-Za-z0-9]*)-(\d+)$/.exec(text);
      filter.or = ident ? [{ title: { containsIgnoreCase: text } }, { team: { key: { eq: ident[1]!.toUpperCase() } }, number: { eq: Number(ident[2]) } }] : [{ title: { containsIgnoreCase: text } }];
    }
    const d = await this.gql<{ issues: { nodes: RawIssue[]; pageInfo: { hasNextPage: boolean; endCursor?: string } } }>(
      `query($filter: IssueFilter, $after: String) { issues(first: ${PAGE}, after: $after, filter: $filter, orderBy: updatedAt) { nodes { ${ISSUE_FIELDS} } pageInfo { hasNextPage endCursor } } }`,
      { filter, after: q.after },
    );
    return { tickets: d.issues.nodes.map(toTicket), next: d.issues.pageInfo.hasNextPage ? d.issues.pageInfo.endCursor : undefined };
  }

  /** These tickets, in the order asked; throws if any is missing. */
  async issuesByIds(ids: string[]): Promise<Ticket[]> {
    if (!ids.length) return [];
    const d = await this.gql<{ issues: { nodes: RawIssue[] } }>(`query($ids: [ID!]) { issues(first: 100, filter: { id: { in: $ids } }) { nodes { ${ISSUE_FIELDS} } } }`, { ids });
    const byId = new Map(d.issues.nodes.map((i) => [i.id, toTicket(i)]));
    const missing = ids.filter((id) => !byId.has(id));
    if (missing.length) throw new LinearError(`Linear didn't return ${missing.length} of the tickets (deleted, or not visible to this key).`);
    return ids.map((id) => byId.get(id)!);
  }

  /** Add a comment (markdown) to a ticket. */
  async comment(issueId: string, body: string): Promise<void> {
    const d = await this.gql<{ commentCreate: { success: boolean } }>(`mutation($input: CommentCreateInput!) { commentCreate(input: $input) { success } }`, { input: { issueId, body } });
    if (!d.commentCreate.success) throw new LinearError("Linear didn't add the comment.");
  }

  /**
   * Move a ticket to its team's review state: a started state whose name mentions review. Returns the state's
   * name, or undefined when the team has none (the ticket stays where it is).
   */
  async moveToReview(issueId: string): Promise<string | undefined> {
    const d = await this.gql<{ issue: { team: { states: { nodes: { id: string; name: string; type: string }[] } } } | null }>(
      `query($id: String!) { issue(id: $id) { team { states { nodes { id name type } } } } }`,
      { id: issueId },
    );
    const state = d.issue?.team.states.nodes.find((s) => s.type === "started" && /review/i.test(s.name));
    if (!state) return undefined;
    const u = await this.gql<{ issueUpdate: { success: boolean } }>(`mutation($id: String!, $input: IssueUpdateInput!) { issueUpdate(id: $id, input: $input) { success } }`, { id: issueId, input: { stateId: state.id } });
    if (!u.issueUpdate.success) throw new LinearError("Linear didn't move the ticket.");
    return state.name;
  }
}
