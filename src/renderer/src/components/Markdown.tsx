// Markdown renderer for agent output: GFM, shiki-highlighted code, and inline directive cards.

import { createContext, useContext, useEffect, useMemo, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import type { Components, Options } from "react-markdown";
import remarkGfm from "remark-gfm";
import type { PrFileIndex } from "../../../shared/codeRefs";
import {
  ADDITIONAL_REVIEWERS_LANG,
  ATTENTION_LANG,
  CLASSIFICATION_LANG,
  DIFF_LANG,
  FILE_LANG,
  PROPOSAL_LANG,
  QUESTIONS_LANG,
  directiveBlocks,
  classificationReason,
  parseAdditionalReviewers,
  parseAttention,
  parseClassification,
  parseLocationCard,
  parseProposal,
  parseQuestions,
} from "../../../shared/directives";
import { RECOMMENDATION_TITLES, SECTION_TITLES } from "../../../shared/types";
import type { ReviewerRequestStatus, SaveResult } from "../../../shared/types";
import { highlight } from "../highlighter";
import { remarkCodeRefs } from "../../../shared/remarkCodeRefs";
import { SKILL_URL_SCHEME, remarkSkillRefs } from "../../../shared/remarkSkillRefs";
import {
  FILE_URL_SCHEME,
  findSection,
  parseFileUrl,
  resolveDocumentLink,
  resolveFileRef,
} from "../../../shared/viewers";
import { ReviewedContext, ViewerContext } from "../viewerContext";
import { AttentionCard, DiffCard, FileCard } from "./ViewerCards";
import { CopyButton } from "./CopyButton";
import { SkillLink } from "./SkillLink";
import { Tooltip } from "./Tooltip";

/** Props for a highlighted code block. */
interface CodeBlockProps {
  /** Source code. */
  code: string;
  /** Fence language. */
  lang: string;
}

/** Code block that renders plain text immediately and swaps in shiki HTML when ready. */
function CodeBlock({ code, lang }: CodeBlockProps): ReactElement {
  const [html, setHtml] = useState<string>("");
  useEffect(() => {
    let live: boolean = true;
    void highlight(code, lang).then((result: string) => {
      if (live) setHtml(result);
    });
    return () => {
      live = false;
    };
  }, [code, lang]);
  if (!html) {
    return (
      <pre>
        <code>{code}</code>
      </pre>
    );
  }
  // Shiki escapes the source text, so its HTML is safe to inject.
  return <div className="code-block" dangerouslySetInnerHTML={{ __html: html }} />;
}

type PluggableList = NonNullable<Options["remarkPlugins"]>;
type Pluggable = PluggableList[number];

interface ReviewerRequestAction {
  status: ReviewerRequestStatus;
  /** Set when a reset closed the request, whether or not it ran. */
  closed?: boolean;
  onStart: () => Promise<SaveResult>;
}

const DirectiveActionsContext = createContext<{
  postQuestions?: (markdown: string) => void;
  reviewerRequest?: ReviewerRequestAction;
  directiveOffsets?: ReadonlySet<number>;
  document?: RepositoryDocument;
}>({});

/** A Markdown file of the PR, against which its links resolve. */
interface RepositoryDocument {
  /** Repository-relative path. */
  path: string;
  /** GitHub URL of the file at the revision shown. */
  url: string;
}

/** Scrolls to a heading or footnote that a link in the same document names. */
function showSection(link: Element, section: string): void {
  const body = link.closest(".md");
  const headings = [...(body?.querySelectorAll("h1, h2, h3, h4, h5, h6") ?? [])];
  const target =
    body?.querySelector("#" + CSS.escape(section)) ??
    headings[
      findSection(
        section,
        headings.map((heading) => heading.textContent),
      )
    ];
  target?.scrollIntoView({ block: "start" });
}

/** Renders the questions as a numbered Markdown list for copying and posting. */
export function questionsMarkdown(questions: readonly string[]): string {
  return questions.map((question: string, index: number) => `${index + 1}. ${question}`).join("\n");
}

/** Inline card for a structured agent directive. */
function DirectiveCard({ lang, body }: { lang: string; body: string }): ReactElement | null {
  const { postQuestions, reviewerRequest } = useContext(DirectiveActionsContext);
  if (lang === CLASSIFICATION_LANG) {
    const directive = parseClassification(body);
    if (!directive) return null;
    const { previous, detail } = classificationReason(directive.reason);
    const title = directive.recommendation
      ? `Recommendation: ${previous ? previous + " → " : ""}${RECOMMENDATION_TITLES[directive.recommendation]}`
      : `Classified → ${SECTION_TITLES[directive.section]}`;
    const reason = !directive.recommendation && previous ? `Was ${previous}: ${detail}` : detail;
    return (
      <div className="card bottom-line">
        <div className="card-title">⟐ {title}</div>
        {directive.tag && <span className="chip">{directive.tag}</span>} {reason}
      </div>
    );
  }
  if (lang === QUESTIONS_LANG) {
    const directive = parseQuestions(body);
    if (!directive) return null;
    return <QuestionsCard questions={directive.questions} onPost={postQuestions} />;
  }
  if (lang === ADDITIONAL_REVIEWERS_LANG) {
    const reviewers = parseAdditionalReviewers(body);
    if (!reviewers || !reviewerRequest) return null;
    return <AdditionalReviewersCard reviewers={reviewers} request={reviewerRequest} />;
  }
  if (lang === ATTENTION_LANG) {
    const locations = parseAttention(body);
    return locations ? <AttentionCard locations={locations} /> : null;
  }
  if (lang === DIFF_LANG || lang === FILE_LANG) {
    const location = parseLocationCard(body);
    if (!location) return null;
    return lang === DIFF_LANG ? <DiffCard location={location} /> : <FileCard location={location} />;
  }
  const proposal = parseProposal(body);
  if (!proposal) return null;
  return (
    <div className="card proposal">
      <div className="card-title">⚙ Config proposal · {proposal.key}</div>
      <div className="mono">{JSON.stringify(proposal.value)}</div>
      <div>{proposal.reason} Review it in the proposals queue.</div>
    </div>
  );
}

/** Shows the questions and actions that use their Markdown list. */
function QuestionsCard({
  questions,
  onPost,
}: {
  questions: readonly string[];
  onPost: ((markdown: string) => void) | undefined;
}): ReactElement {
  const markdown: string = questionsMarkdown(questions);

  return (
    <div className="card questions">
      <div className="card-title">? Questions for the implementer</div>
      <ol>
        {questions.map((question: string, index: number) => (
          <li key={index}>{question}</li>
        ))}
      </ol>
      <div className="question-actions">
        {onPost && (
          <button className="btn" type="button" onClick={() => onPost(markdown)}>
            Post as comment…
          </button>
        )}
        <CopyButton text={markdown} />
      </div>
    </div>
  );
}

function AdditionalReviewersCard({
  reviewers,
  request,
}: {
  reviewers: string[];
  request: ReviewerRequestAction;
}): ReactElement {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const labels: Record<ReviewerRequestStatus, string> = {
    pending: "",
    queued: "Queued",
    running: "Running",
    completed: "Complete",
    retry: "Retry available",
  };
  const canStart = request.status === "pending" || request.status === "retry";

  async function start(): Promise<void> {
    setBusy(true);
    setError("");
    try {
      const result = await request.onStart();
      if (!result.ok) setError(result.error);
    } catch {
      setError("Could not start reviewers.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="card questions">
      <div className="card-title">Additional reviewers</div>
      <ol>
        {reviewers.map((name) => (
          <li key={name}>{name}</li>
        ))}
      </ol>
      <div className="question-actions">
        <button className="btn" type="button" disabled={busy || !canStart} onClick={() => void start()}>
          {request.status === "retry" ? "Retry reviewers" : "Start reviewers"}
        </button>
        <span className="copy-status" role="status">
          {error || (!request.closed && labels[request.status])}
        </span>
      </div>
    </div>
  );
}

function textOf(children: ReactNode): string {
  if (typeof children === "string") return children;
  if (Array.isArray(children)) return children.map(textOf).join("");
  return "";
}

const CARD_LANGS: readonly string[] = [
  CLASSIFICATION_LANG,
  PROPOSAL_LANG,
  QUESTIONS_LANG,
  ADDITIONAL_REVIEWERS_LANG,
  ATTENTION_LANG,
  DIFF_LANG,
  FILE_LANG,
];

const MarkdownCode: NonNullable<Components["code"]> = ({ className, children, node }) => {
  const { directiveOffsets } = useContext(DirectiveActionsContext);
  const lang: string | undefined = /language-([\w-]+)/.exec(className ?? "")?.[1];
  const code = textOf(children).replace(/\n$/, "");
  if (!lang && !code.includes("\n")) return <code>{children}</code>;
  if (lang && CARD_LANGS.includes(lang) && directiveOffsets?.has(node?.position?.start.offset ?? -1)) {
    return <DirectiveCard lang={lang} body={code} />;
  }
  return <CodeBlock code={code} lang={lang ?? "text"} />;
};

const MarkdownLink: NonNullable<Components["a"]> = ({
  href,
  children,
  className,
  title,
  "aria-label": label,
}) => {
  const { open } = useContext(ViewerContext);
  const reviewed = useContext(ReviewedContext);
  const { document } = useContext(DirectiveActionsContext);
  if (href?.startsWith(SKILL_URL_SCHEME))
    return (
      <SkillLink skill={href.slice(SKILL_URL_SCHEME.length)} className={className}>
        {children}
      </SkillLink>
    );
  const file = href && parseFileUrl(href);
  const linked = document && href ? resolveDocumentLink(href, document.path) : undefined;
  return (
    <Tooltip content={title ?? ""}>
      <a
        href={href}
        className={className}
        aria-label={label}
        onClick={(event) => {
          event.preventDefault();
          if (file) open({ ...file, reviewed });
          else if (linked?.section && linked.path === document?.path)
            showSection(event.currentTarget, linked.section);
          // Only GitHub can show a folder.
          else if (linked && /(^|\/)$/.test(linked.path))
            void window.reviewBuddy.openExternal(new URL(href!, document!.url).href);
          else if (linked) open({ kind: "file", path: linked.path, range: linked.range });
          // The main process accepts only https://github.com URLs, for the default browser.
          else if (href) void window.reviewBuddy.openExternal(href);
        }}
      >
        {children}
      </a>
    </Tooltip>
  );
};

const components: Components = {
  pre: ({ children }) => <>{children}</>,
  code: MarkdownCode,
  // Agent output never loads images: remote URLs could leak data, so show the alt text instead.
  img: ({ alt }) => <span className="mono">[image{alt ? `: ${alt}` : ""}]</span>,
  a: MarkdownLink,
};

/** Props for the markdown renderer. */
export interface MarkdownProps {
  /** Markdown source. */
  source: string;
  /** Whether ReviewBuddy directive fences can render as cards. */
  renderDirectives?: boolean;
  /** Set when the source is a file of the PR, so that its links open other files and its own sections. */
  document?: RepositoryDocument;
  /** The PR's changed files; when given, code references such as `service.py:38` open the file. */
  fileIndex?: PrFileIndex | null;
  /** When given, a questions card offers a button that calls this with the questions as markdown. */
  onPostQuestions?: (markdown: string) => void;
  /** Approval action for a reviewer request generated by ReviewBuddy. */
  reviewerRequest?: ReviewerRequestAction;
  /** When given, invocations of these skills (`/name` or `$name`) link to the skill's file. */
  skills?: ReadonlySet<string>;
}

/** Keeps the links that ReviewBuddy's own plugins make; react-markdown would otherwise drop their schemes. */
function urlTransform(url: string): string {
  return url.startsWith(SKILL_URL_SCHEME) || url.startsWith(FILE_URL_SCHEME) ? url : defaultUrlTransform(url);
}

/**
 * Renders markdown with GitHub-flavored extensions, highlighted code, and directive cards.
 *
 * @param props Markdown source, optional file index for code-reference links, and optional handler
 *   for posting a questions directive as a PR comment, and optional skill names to link.
 * @returns Rendered markdown.
 */
export function Markdown({
  source,
  renderDirectives = true,
  document,
  fileIndex,
  onPostQuestions,
  reviewerRequest,
  skills,
}: MarkdownProps): ReactElement {
  const plugins: PluggableList = useMemo(() => {
    const list: PluggableList = [remarkGfm];
    if (fileIndex) list.push(remarkCodeRefs((ref) => resolveFileRef(ref, fileIndex)) as unknown as Pluggable);
    if (skills?.size) list.push(remarkSkillRefs(skills) as unknown as Pluggable);
    return list;
  }, [fileIndex, skills]);
  const directiveOffsets = useMemo(
    () => (renderDirectives ? new Set(directiveBlocks(source).map(({ offset }) => offset)) : undefined),
    [source, renderDirectives],
  );
  return (
    <DirectiveActionsContext.Provider
      value={{ postQuestions: onPostQuestions, reviewerRequest, directiveOffsets, document }}
    >
      <div className="md">
        <ReactMarkdown remarkPlugins={plugins} components={components} urlTransform={urlTransform}>
          {source}
        </ReactMarkdown>
      </div>
    </DirectiveActionsContext.Provider>
  );
}
