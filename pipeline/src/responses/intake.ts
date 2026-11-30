import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { DeveloperResponse, PluginCurated, type ResponseMessage } from "@atlas/schema";
import { Document, isMap, isSeq, parseDocument, Scalar, YAMLSeq } from "yaml";
import type { z } from "zod";
import { paths } from "../paths.ts";

type Response = z.infer<typeof DeveloperResponse>;
type Message = z.infer<typeof ResponseMessage>;

/**
 * A developer's response to their plugin's card, from a "Respond to your plugin's card" issue
 * (.github/ISSUE_TEMPLATE/card-response.yml). When the issue's author maintains the plugin's
 * repository, the response goes on the plugin's page at once, marked "We're checking"
 * (data/plugins/<slug>.yaml and the profile the page reads), and the issue gets a note saying so.
 * Our reply and the final status are added by hand later, after the finding is re-checked: the
 * reply speaks for the site, and a corrected check changes the card of every plugin.
 */

export const SITE_REPO = "iliasbeshimov/zoteroplugins.org";
export const LABEL = "card-response";
/** Marks our note on an issue, so an edited issue doesn't get a second one. */
export const NOTE_MARK = "<!-- zoteroplugins:card-response -->";
/** Longer responses are cut at a paragraph and point to the issue for the rest. */
export const MAX_TEXT = 10000;

export interface ResponseForm {
  plugin: string | null;
  about: Response["about"];
  version: string | null;
  text: string;
  maintainerTicked: boolean;
}

const ABOUT: [RegExp, Response["about"]][] = [
  [/^source transparency/i, "source-transparency"],
  [/^data sharing/i, "data-sharing"],
  [/^capabilities/i, "capabilities"],
  [/^compatibility/i, "compatibility"],
];

/** The form's field headings, in order (card-response.yml). A response can have `###` headings too. */
const FIELDS = [
  "Plugin",
  "Which part of the card?",
  "Version",
  "Your response",
  "Evidence",
  "Maintainer",
];

/** The issue form's sections: `### Plugin`, `### Your response`, … ("_No response_" is empty). */
export function parseForm(body: string): ResponseForm {
  const sections = new Map<string, string>();
  const text = `\n${body.replace(/\r\n?/g, "\n")}`;
  // Each field starts at its own heading, found in order, so a heading inside the developer's
  // response ("### 1. What is the Microsoft executable for?") stays part of it.
  const starts: { name: string; at: number; end: number }[] = [];
  let from = 0;
  for (const name of FIELDS) {
    const at = text.indexOf(`\n### ${name}\n`, from);
    if (at < 0) continue;
    starts.push({ name, at, end: at + name.length + 6 });
    from = at + 1;
  }
  starts.forEach((s, i) => {
    const value = text.slice(s.end, starts[i + 1]?.at ?? text.length).trim();
    sections.set(s.name.toLowerCase(), value === "_No response_" ? "" : value);
  });
  const get = (name: string) => sections.get(name) || null;
  const aboutText = get("which part of the card?") ?? "";
  return {
    plugin: get("plugin"),
    about: ABOUT.find(([re]) => re.test(aboutText))?.[1] ?? "other",
    version: get("version")?.replace(/^v(?=\d)/, "") ?? null,
    text: get("your response") ?? "",
    maintainerTicked: /-\s*\[x\]/i.test(sections.get("maintainer") ?? ""),
  };
}

/** The response as published: line ends trimmed, and cut at a paragraph when far too long. */
export function responseText(text: string, issueUrl: string): string {
  const clean = text
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (clean.length <= MAX_TEXT) return clean;
  const note = `\n\n[The rest of this response is in the issue: ${issueUrl}]`;
  const room = MAX_TEXT - note.length;
  const cut = clean.lastIndexOf("\n\n", room);
  return `${clean.slice(0, cut > room / 2 ? cut : room).trimEnd()}${note}`;
}

/** The listed plugin a form's "Plugin" field names: its page on the site or its repository. */
export function slugFor(field: string | null, slugs: Record<string, string>): string | null {
  if (!field) return null;
  const page = field.match(/zoteroplugins\.org\/p\/([a-z0-9-]+)/i)?.[1]?.toLowerCase();
  if (page && Object.values(slugs).includes(page)) return page;
  const repo = field.match(/github\.com\/([\w.-]+)\/([\w.-]+?)(?:\.git)?(?:[/#?\s]|$)/i);
  if (repo) return slugs[`${repo[1]}/${repo[2]}`.toLowerCase()] ?? null;
  const bare = field.trim().match(/^([\w.-]+)\/([\w.-]+)$/);
  return bare ? (slugs[`${bare[1]}/${bare[2]}`.toLowerCase()] ?? null) : null;
}

/**
 * Adds a response to a plugin's curated file, or updates it when the issue was edited: only while
 * we haven't replied, so an edit never changes text we've answered. Returns the new YAML, or null
 * when nothing changes. Comments and formatting in the file are kept.
 */
export function upsertResponse(
  yamlText: string | null,
  base: { slug: string; repo: string },
  response: Response,
): string | null {
  const doc: Document = yamlText
    ? parseDocument(yamlText)
    : new Document({ schemaVersion: 1, slug: base.slug, repo: base.repo, status: "listed" });
  const quoted = (v: string) => Object.assign(new Scalar(v), { type: Scalar.QUOTE_DOUBLE });
  const block = (v: string) => Object.assign(new Scalar(v), { type: Scalar.BLOCK_LITERAL });
  const node = doc.createNode({
    date: quoted(response.date),
    from: response.from,
    about: response.about,
    ...(response.version ? { version: quoted(response.version) } : {}),
    text: block(response.text),
    url: response.url,
    status: response.status,
  });
  let list = doc.get("responses");
  if (!isSeq(list)) {
    list = new YAMLSeq();
    doc.set("responses", list);
  }
  const seq = list as YAMLSeq;
  const at = seq.items.findIndex((item) => isMap(item) && item.get("url") === response.url);
  if (at >= 0) {
    const old = seq.items[at];
    if (!isMap(old) || old.get("status") !== "open" || old.get("reply")) return null;
    const same =
      old.get("text") === response.text &&
      old.get("about") === response.about &&
      (old.get("version") ?? null) === (response.version ?? null);
    if (same) return null;
    seq.items[at] = node;
  } else seq.items.push(node);
  const out = doc.toString({ lineWidth: 0 });
  // The file must still be valid: a bad response never reaches the site.
  PluginCurated.parse(parseDocument(out).toJS());
  return out;
}

export interface Verification {
  ok: boolean;
  how: string;
}

type Get = (path: string) => Promise<{ status: number; data: unknown }>;

/**
 * Whether a GitHub account maintains a repository, from what anyone can see: it owns the
 * repository, it published one of its recent releases, or it's a public member of the
 * organisation that owns it. Collaborator lists need push access to the repository, so a
 * maintainer who is none of these is checked by hand.
 */
export async function verifyMaintainer(
  get: Get,
  repo: string,
  login: string,
): Promise<Verification> {
  const [owner = ""] = repo.split("/");
  const who = login.toLowerCase();
  if (owner.toLowerCase() === who) return { ok: true, how: `owns ${repo}` };
  const releases = await get(`/repos/${repo}/releases?per_page=30`);
  if (
    releases.status === 200 &&
    Array.isArray(releases.data) &&
    releases.data.some(
      (r) => (r as { author?: { login?: string } }).author?.login?.toLowerCase() === who,
    )
  )
    return { ok: true, how: `published releases of ${repo}` };
  const member = await get(`/orgs/${owner}/members/${login}`);
  if (member.status === 204) return { ok: true, how: `is a public member of ${owner}` };
  return {
    ok: false,
    how: `doesn't own ${repo}, hasn't published one of its last 30 releases and isn't a public member of ${owner}`,
  };
}

/** Our note on the issue. */
export function noteFor(login: string, slug: string | null, v: Verification | null): string {
  if (!slug)
    return `${NOTE_MARK}\nThanks, @${login}. We couldn't tell which listed plugin this is about from the "Plugin" field. Could you edit the issue and put the plugin's page on zoteroplugins.org or its GitHub repository there? We'll pick it up from the edit.`;
  if (!v?.ok)
    return `${NOTE_MARK}\nThanks, @${login}. We publish responses from people who maintain the plugin's repository, and we couldn't confirm that automatically. We'll check by hand and reply here.`;
  return `${NOTE_MARK}\nThanks, @${login}. Your response is now on the plugin's page, https://zoteroplugins.org/p/${slug}#developer-response (it can take a few minutes to appear), marked "We're checking". We'll re-check the finding against the release file and reply here, usually within a day. If our check was wrong, we fix it for every plugin, and the card changes with it. Anything you add to this issue later goes on the page too, with our replies.`;
}

export interface IntakeResult {
  issue: number;
  slug: string | null;
  verified: boolean;
  changed: boolean;
  note: string | null;
  skipped?: string;
}

interface Issue {
  number: number;
  state: string;
  body: string | null;
  html_url: string;
  created_at: string;
  user: { login: string; type?: string };
  title?: string;
  labels: { name: string }[];
  pull_request?: unknown;
  closed_by?: { login: string } | null;
  state_reason?: string | null;
}

/**
 * Whether an issue is a response to a card: it has the form's label or, when GitHub dropped the
 * label, the form's "[card]" title and its "Your response" field. GitHub silently ignores labels a
 * non-collaborator sets through the API (an agent or `gh issue create` filing the form's text):
 * #10 and #18 arrived that way, and #18 never reached its page.
 */
export function isCardResponse(issue: Pick<Issue, "labels" | "title" | "body">): boolean {
  if (issue.labels.some((l) => l.name === LABEL)) return true;
  return (
    /^\s*\[card\]/i.test(issue.title ?? "") && /^###\s*Your response\s*$/im.test(issue.body ?? "")
  );
}

/**
 * Whether a run reads this issue. An open one, always. A closed one only when its own author
 * closed it as completed before any run left our note: a run can wait hours behind the census,
 * and a developer who sees the card already fixed may close the issue meanwhile (#11, closed 49
 * minutes after it was opened, while the run waited 4 hours). Closed as not planned or as a
 * duplicate reads as withdrawn, so it isn't published. Issues we closed after replying stay
 * closed to it.
 */
export function shouldRead(
  issue: Pick<Issue, "state" | "user" | "closed_by" | "state_reason">,
  comments: { body?: string }[],
): boolean {
  if (issue.state === "open") return true;
  const byAuthor = issue.closed_by?.login.toLowerCase() === issue.user.login.toLowerCase();
  const completed = !issue.state_reason || issue.state_reason === "completed";
  return byAuthor && completed && !comments.some((c) => c.body?.includes(NOTE_MARK));
}

interface Comment {
  body?: string;
  created_at?: string;
  html_url?: string;
  user?: { login: string };
}

async function commentsOf(get: Get, number: number): Promise<Comment[]> {
  const res = await get(`/repos/${SITE_REPO}/issues/${number}/comments?per_page=100`);
  return (Array.isArray(res.data) ? res.data : []) as Comment[];
}

/** The plugin's profile gets the curated responses, as `atlas profile` would write them. */
async function patchProfile(slug: string, responses: Response[]): Promise<void> {
  const file = join(paths.generated, slug, "profile.json");
  const profile = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>;
  if (JSON.stringify(profile.responses ?? []) === JSON.stringify(responses)) return;
  const out: Record<string, unknown> = {};
  let placed = false;
  for (const [k, v] of Object.entries(profile)) {
    if (k === "responses") continue;
    out[k] = v;
    // Where the profile builder puts it (run.ts): right after integrityEvents.
    if (k === "integrityEvents" && responses.length) {
      out.responses = responses;
      placed = true;
    }
  }
  if (!placed && responses.length) out.responses = responses;
  await writeFile(file, `${JSON.stringify(out, null, 1)}\n`);
}

/**
 * Reads one issue and publishes its response when its author maintains the plugin. `post` leaves
 * the note on the issue (once); without it the run only writes files (a dry run on a laptop).
 */
export async function intakeIssue(
  number: number,
  gh: { get: Get; post?: (path: string, body: unknown) => Promise<{ status: number }> },
): Promise<IntakeResult> {
  const res = await gh.get(`/repos/${SITE_REPO}/issues/${number}`);
  if (res.status !== 200) throw new Error(`issue ${number}: HTTP ${res.status}`);
  const issue = res.data as Issue;
  const base: IntakeResult = {
    issue: number,
    slug: null,
    verified: false,
    changed: false,
    note: null,
  };
  if (issue.pull_request) return { ...base, skipped: "a pull request" };
  if (!isCardResponse(issue)) return { ...base, skipped: "not a card response" };
  if (issue.state !== "open" && !shouldRead(issue, await commentsOf(gh.get, number)))
    return { ...base, skipped: "closed" };
  // Give it the label GitHub dropped, so it's listed and handled like any other response.
  if (gh.post && !issue.labels.some((l) => l.name === LABEL))
    await gh.post(`/repos/${SITE_REPO}/issues/${number}/labels`, { labels: [LABEL] });
  const form = parseForm(issue.body ?? "");
  if (!form.text) return { ...base, skipped: "no response text" };
  const slugs = JSON.parse(
    await readFile(join(paths.root, "data", "slugs.json"), "utf8"),
  ) as Record<string, string>;
  const slug = slugFor(form.plugin, slugs);
  const repo = slug ? Object.keys(slugs).find((k) => slugs[k] === slug) : undefined;
  let verification: Verification | null = null;
  let changed = false;
  if (slug && repo) {
    verification = await verifyMaintainer(gh.get, repo, issue.user.login);
    if (verification.ok) {
      const response = DeveloperResponse.parse({
        date: issue.created_at.slice(0, 10),
        from: issue.user.login,
        about: form.about,
        ...(form.version && /^\d/.test(form.version) ? { version: form.version } : {}),
        text: responseText(form.text, issue.html_url),
        url: issue.html_url,
        status: "open",
      });
      const file = join(paths.root, "data", "plugins", `${slug}.yaml`);
      let text: string | null = null;
      try {
        text = await readFile(file, "utf8");
      } catch {
        text = null;
      }
      const curated = text ? PluginCurated.parse(parseDocument(text).toJS()) : null;
      const out = upsertResponse(text, { slug, repo: curated?.repo ?? repo }, response);
      if (out) {
        await writeFile(file, out);
        const responses = PluginCurated.parse(parseDocument(out).toJS()).responses;
        await patchProfile(slug, responses);
        changed = true;
      }
    }
  }
  // One note per issue: an edit that fixes the plugin link gets the published note.
  let note: string | null = null;
  if (gh.post) {
    const noted = (await commentsOf(gh.get, number)).filter((c) => c.body?.includes(NOTE_MARK));
    const wanted = noteFor(issue.user.login, slug, verification);
    const already = noted.some(
      (c) =>
        c.body === wanted || (verification?.ok && c.body?.includes("is now on the plugin's page")),
    );
    if (!already) {
      await gh.post(`/repos/${SITE_REPO}/issues/${number}/comments`, { body: wanted });
      note = wanted;
    }
    if (
      slug &&
      verification &&
      !verification.ok &&
      !issue.labels.some((l) => l.name === "needs-check")
    )
      await gh.post(`/repos/${SITE_REPO}/issues/${number}/labels`, { labels: ["needs-check"] });
  }
  return { ...base, slug, verified: Boolean(verification?.ok), changed, note };
}

/**
 * Every open card response (see `isCardResponse`), oldest first, then the ones closed in the last 30 days that
 * `shouldRead` lets through. The workflow runs this whichever issue started it: GitHub keeps one
 * waiting run per concurrency group, so a run cancelled while the census held the group loses
 * nothing.
 */
export async function intakeOpen(gh: Parameters<typeof intakeIssue>[1]): Promise<IntakeResult[]> {
  const since = new Date(Date.now() - 30 * 86_400_000).toISOString();
  const out: IntakeResult[] = [];
  for (const state of ["open", `closed&since=${since}`]) {
    const res = await gh.get(
      `/repos/${SITE_REPO}/issues?state=${state}&per_page=100&sort=created&direction=asc`,
    );
    if (res.status !== 200 || !Array.isArray(res.data))
      throw new Error(`issues: HTTP ${res.status}`);
    for (const i of res.data as Issue[]) {
      if (i.pull_request || !isCardResponse(i)) continue;
      const r = await intakeIssue(i.number, gh);
      if (r.skipped !== "closed") out.push(r);
    }
  }
  return out;
}

/** GitHub's REST API with the workflow's token. */
export function restClient(token: string | undefined) {
  const headers: Record<string, string> = {
    accept: "application/vnd.github+json",
    "user-agent": "zoteroplugins.org card responses",
    "x-github-api-version": "2022-11-28",
    ...(token ? { authorization: `Bearer ${token}` } : {}),
  };
  return {
    get: async (path: string) => {
      const r = await fetch(`https://api.github.com${path}`, { headers });
      return { status: r.status, data: r.status === 204 ? null : await r.json().catch(() => null) };
    },
    post: async (path: string, body: unknown) => {
      const r = await fetch(`https://api.github.com${path}`, {
        method: "POST",
        headers: { ...headers, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      if (r.status >= 300) throw new Error(`POST ${path}: HTTP ${r.status}`);
      return { status: r.status };
    },
  };
}

/** The site's owner: only their comment can be our reply. */
export const OWNER = "iliasbeshimov";
/**
 * Marks a comment as our reply to the response, with its final status. The reply flow in the
 * private outreach repository adds it when Ilias approves a draft; an owner comment without it is
 * conversation, and the page keeps what it has.
 */
export const REPLY_MARK = /<!--\s*zoteroplugins:reply\s+status=([a-z-]+)\s*-->/;
const REPLY_STATUSES = ["corrected", "fixed", "finding-stands", "noted"] as const;
/** What a page holds (DeveloperResponse.reply). */
export const MAX_REPLY = 2000;

export interface Reply {
  status: (typeof REPLY_STATUSES)[number];
  text: string;
  date: string;
}

/** Our reply: the owner's last comment that carries REPLY_MARK. Fails loudly on a bad one. */
export function replyFrom(comments: Comment[], where: string): Reply | null {
  for (const c of [...comments].reverse()) {
    if (c.user?.login !== OWNER || !c.body) continue;
    const m = c.body.match(REPLY_MARK);
    if (!m) continue;
    const status = REPLY_STATUSES.find((s) => s === m[1]);
    if (!status) throw new Error(`${where}: unknown reply status "${m[1]}"`);
    const text = c.body.replace(REPLY_MARK, "").trim();
    if (text.length > MAX_REPLY)
      throw new Error(
        `${where}: our reply is ${text.length} characters and a page holds ${MAX_REPLY}; shorten the comment on GitHub and the next run records it`,
      );
    return { status, text, date: (c.created_at ?? new Date().toISOString()).slice(0, 10) };
  }
  return null;
}

/** The plugin file with our reply on the response from `url`; null when it already says so. */
export function setReply(yamlText: string, url: string, reply: Reply): string | null {
  const doc = parseDocument(yamlText);
  const list = doc.get("responses");
  const item = isSeq(list)
    ? (list as YAMLSeq).items.find((i) => isMap(i) && i.get("url") === url)
    : undefined;
  if (!item || !isMap(item)) return null;
  if (
    item.get("status") === reply.status &&
    item.get("reply") === reply.text &&
    item.get("repliedAt") === reply.date
  )
    return null;
  item.set("status", reply.status);
  item.set("reply", Object.assign(new Scalar(reply.text), { type: Scalar.BLOCK_LITERAL }));
  item.set("repliedAt", Object.assign(new Scalar(reply.date), { type: Scalar.QUOTE_DOUBLE }));
  const out = doc.toString({ lineWidth: 0 });
  PluginCurated.parse(parseDocument(out).toJS());
  return out;
}

/**
 * The conversation after the developer's first message: every comment by the issue's author (the
 * maintainer whose response is published) and by the site's owner, in order. Our note on the
 * issue, other people's comments and HTML comments (the reply mark) are left out; a comment that's
 * only a mark adds nothing.
 */
export function messagesFrom(author: string, comments: Comment[], issueUrl: string): Message[] {
  const dev = author.toLowerCase();
  const out: Message[] = [];
  for (const c of comments) {
    const login = c.user?.login ?? "";
    const body = c.body ?? "";
    if (!body || body.includes(NOTE_MARK) || !c.created_at) continue;
    const by = login === OWNER ? "us" : login.toLowerCase() === dev ? "developer" : null;
    if (!by) continue;
    const url = c.html_url ?? issueUrl;
    const text = responseText(body.replace(/<!--[\s\S]*?-->/g, ""), url);
    if (!text) continue;
    out.push({ by, from: login, date: c.created_at.slice(0, 10), url, text });
  }
  return out;
}

/**
 * The plugin file with the conversation on the response from `url`: our latest marked reply sets
 * the status (as `setReply`), and `messages` is replaced by what the issue says now. The
 * developer's first message is left as it is. Null when nothing changes or the response isn't
 * published.
 */
export function setThread(
  yamlText: string,
  url: string,
  reply: Reply | null,
  messages: Message[],
): string | null {
  const withReply = reply ? setReply(yamlText, url, reply) : null;
  const doc = parseDocument(withReply ?? yamlText);
  const list = doc.get("responses");
  const item = isSeq(list)
    ? (list as YAMLSeq).items.find((i) => isMap(i) && i.get("url") === url)
    : undefined;
  if (!item || !isMap(item)) return null;
  const old = item.get("messages");
  const before = JSON.stringify(isSeq(old) ? old.toJSON() : []);
  if (before === JSON.stringify(messages)) return withReply;
  if (messages.length) {
    const quoted = (v: string) => Object.assign(new Scalar(v), { type: Scalar.QUOTE_DOUBLE });
    const block = (v: string) => Object.assign(new Scalar(v), { type: Scalar.BLOCK_LITERAL });
    item.set(
      "messages",
      doc.createNode(messages.map((m) => ({ ...m, date: quoted(m.date), text: block(m.text) }))),
    );
  } else item.delete("messages");
  const out = doc.toString({ lineWidth: 0 });
  PluginCurated.parse(parseDocument(out).toJS());
  return out;
}

/** Each published response's issue and the plugin it's on, from data/plugins/<slug>.yaml. */
async function publishedResponses(): Promise<Map<string, string>> {
  const dir = join(paths.root, "data", "plugins");
  const out = new Map<string, string>();
  for (const name of await readdir(dir)) {
    if (!name.endsWith(".yaml")) continue;
    const text = await readFile(join(dir, name), "utf8");
    if (!/^responses:/m.test(text)) continue;
    for (const r of PluginCurated.parse(parseDocument(text).toJS()).responses)
      out.set(r.url, name.slice(0, -".yaml".length));
  }
  return out;
}

/**
 * Puts the conversations on the plugins' pages: every card-response issue updated in the last
 * `days` days, open or closed (we close right after replying), whose response is published. Our
 * latest marked reply sets the status; the developer's follow-ups and all our replies are the
 * conversation.
 */
export async function recordConversations(
  get: Get,
  days = 30,
): Promise<{ issue: number; slug: string; status: string; messages: number }[]> {
  const since = new Date(Date.now() - days * 86_400_000).toISOString();
  const issues: Issue[] = [];
  for (let page = 1; ; page++) {
    const res = await get(
      `/repos/${SITE_REPO}/issues?state=all&since=${since}&per_page=100&page=${page}`,
    );
    if (res.status !== 200 || !Array.isArray(res.data))
      throw new Error(`issues: HTTP ${res.status}`);
    issues.push(...(res.data as Issue[]));
    if (res.data.length < 100) break;
  }
  const published = await publishedResponses();
  const out: { issue: number; slug: string; status: string; messages: number }[] = [];
  for (const issue of issues) {
    if (issue.pull_request || !isCardResponse(issue)) continue;
    const slug = published.get(issue.html_url);
    if (!slug) continue;
    const file = join(paths.root, "data", "plugins", `${slug}.yaml`);
    const text = await readFile(file, "utf8");
    const comments = await commentsOf(get, issue.number);
    const reply = replyFrom(comments, `#${issue.number}`);
    const messages = messagesFrom(issue.user.login, comments, issue.html_url);
    const next = setThread(text, issue.html_url, reply, messages);
    if (!next) continue;
    await writeFile(file, next);
    const responses = PluginCurated.parse(parseDocument(next).toJS()).responses;
    await patchProfile(slug, responses);
    const r = responses.find((x) => x.url === issue.html_url);
    out.push({ issue: issue.number, slug, status: r?.status ?? "", messages: messages.length });
  }
  return out;
}
