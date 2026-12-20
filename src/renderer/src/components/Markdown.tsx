// Markdown renderer for agent output: GFM, shiki-highlighted code, and inline directive cards.

import { createContext, useContext, useEffect, useMemo, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import ReactMarkdown, { defaultUrlTransform } from "react-markdown";
import type { Components, Options } from "react-markdown";
import remarkGfm from "remark-gfm";
import { resolveCodeRef } from "../../../shared/codeRefs";
import type { PrFileIndex } from "../../../shared/codeRefs";
import {
  ADDITIONAL_REVIEWERS_LANG,
  CLASSIFICATION_LANG,
  PROPOSAL_LANG,
  QUESTIONS_LANG,
  classificationReason,
  parseAdditionalReviewers,
  parseClassification,
  parseProposal,
  parseQuestions,
} from "../../../shared/directives";
import { RECOMMENDATION_TITLES, SECTION_TITLES } from "../../../shared/types";
import type { ReviewerRequestStatus, SaveResult } from "../../../shared/types";
import { highlight } from "../highlighter";
import { CODE_REF_CLASS, remarkCodeRefs } from "../../../shared/remarkCodeRefs";
import { SKILL_URL_SCHEME, remarkSkillRefs } from "../../../shared/remarkSkillRefs";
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
  onStart: () => Promise<SaveResult>;
}

const DirectiveActionsContext = createContext<{
  postQuestions?: (markdown: string) => void;
  reviewerRequest?: ReviewerRequestAction;
}>({});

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
  const [copyStatus, setCopyStatus] = useState<string>("");
  const markdown: string = questionsMarkdown(questions);

  async function copyQuestions(): Promise<void> {
    setCopyStatus("");
    try {
      await navigator.clipboard.writeText(markdown);
      setCopyStatus("Copied");
    } catch {
      setCopyStatus("Could not copy");
    }
  }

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
        <button className="btn" type="button" onClick={() => void copyQuestions()}>
          <svg
            viewBox="0 0 16 16"
            width="14"
            height="14"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.4"
            aria-hidden="true"
          >
            <rect x="5.5" y="5.5" width="8.5" height="8.5" rx="1.4" />
            <path d="M3.5 10.5h-.1A1.4 1.4 0 0 1 2 9.1V3.4A1.4 1.4 0 0 1 3.4 2h5.7a1.4 1.4 0 0 1 1.4 1.4v.1" />
          </svg>
          Copy
        </button>
        <span className="copy-status" role="status">
          {copyStatus}
        </span>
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
          {error || labels[request.status]}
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

const components: Components = {
  pre: ({ children }) => <>{children}</>,
  code: ({ className, children }) => {
    const lang: string | undefined = /language-([\w-]+)/.exec(className ?? "")?.[1];
    const code: string = textOf(children).replace(/\n$/, "");
    if (!lang && !code.includes("\n")) return <code>{children}</code>;
    if (
      lang === CLASSIFICATION_LANG ||
      lang === PROPOSAL_LANG ||
      lang === QUESTIONS_LANG ||
      lang === ADDITIONAL_REVIEWERS_LANG
    ) {
      return <DirectiveCard lang={lang} body={code} />;
    }
    return <CodeBlock code={code} lang={lang ?? "text"} />;
  },
  // Agent output never loads images: remote URLs could leak data, so show the alt text instead.
  img: ({ alt }) => <span className="mono">[image{alt ? `: ${alt}` : ""}]</span>,
  // Links open in the default browser (the main process accepts only https://github.com URLs).
  a: ({ href, children, className, title, "aria-label": label }) =>
    href?.startsWith(SKILL_URL_SCHEME) ? (
      <Tooltip content="Open skill file">
        <a
          href="#skill"
          className={className}
          onClick={(event) => {
            event.preventDefault();
            void window.reviewBuddy.openSkill(href.slice(SKILL_URL_SCHEME.length));
          }}
        >
          {children}
        </a>
      </Tooltip>
    ) : (
      <Tooltip content={title ?? ""}>
        <a
          href={href}
          className={className}
          aria-label={label}
          onClick={(event) => {
            event.preventDefault();
            if (href) void window.reviewBuddy.openExternal(href);
          }}
        >
          {children}
          {className?.split(" ").includes(CODE_REF_CLASS) && <ExternalLinkIcon />}
        </a>
      </Tooltip>
    ),
};

/** Square-with-outward-arrow icon marking a link that opens GitHub. */
function ExternalLinkIcon(): ReactElement {
  return (
    <svg className="ext-icon" viewBox="0 0 16 16" width="12" height="12" aria-hidden="true">
      <path
        d="M9.5 2.5h4v4M13.5 2.5 8 8M11.5 9.5v3a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/** Props for the markdown renderer. */
export interface MarkdownProps {
  /** Markdown source. */
  source: string;
  /** The PR's changed files; when given, code references such as `service.py:38` link to GitHub. */
  fileIndex?: PrFileIndex | null;
  /** When given, a questions card offers a button that calls this with the questions as markdown. */
  onPostQuestions?: (markdown: string) => void;
  /** Approval action for a reviewer request generated by ReviewBuddy. */
  reviewerRequest?: ReviewerRequestAction;
  /** When given, invocations of these skills (`/name` or `$name`) link to the skill's file. */
  skills?: ReadonlySet<string>;
}

/** Keeps the `skill:` links the skill plugin makes; react-markdown would otherwise drop the scheme. */
function urlTransform(url: string): string {
  return url.startsWith(SKILL_URL_SCHEME) ? url : defaultUrlTransform(url);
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
  fileIndex,
  onPostQuestions,
  reviewerRequest,
  skills,
}: MarkdownProps): ReactElement {
  const plugins: PluggableList = useMemo(() => {
    const list: PluggableList = [remarkGfm];
    if (fileIndex) list.push(remarkCodeRefs((ref) => resolveCodeRef(ref, fileIndex)) as unknown as Pluggable);
    if (skills?.size) list.push(remarkSkillRefs(skills) as unknown as Pluggable);
    return list;
  }, [fileIndex, skills]);
  return (
    <DirectiveActionsContext.Provider value={{ postQuestions: onPostQuestions, reviewerRequest }}>
      <div className="md">
        <ReactMarkdown remarkPlugins={plugins} components={components} urlTransform={urlTransform}>
          {source}
        </ReactMarkdown>
      </div>
    </DirectiveActionsContext.Provider>
  );
}
