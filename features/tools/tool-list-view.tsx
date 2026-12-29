import Link from "next/link";

import { RetryButton } from "@/components/retry-button";
import { TOOL_CATEGORIES } from "@/convex/domain/catalog";

import { labelFor } from "./messages";

export type ToolRow = {
  id: string;
  name: string;
  category: string;
  condition: string;
  description: string;
  available: boolean;
};

export type ToolListState =
  | { kind: "loading" }
  | { kind: "unavailable" }
  | { kind: "signed-out" }
  | { kind: "error" }
  | { kind: "ready"; tools: readonly ToolRow[] };

type Props = {
  state: ToolListState;
  /** The chosen category, or "" for all categories. */
  category: string;
  onCategoryChange: (category: string) => void;
  /**
   * Ids of the tools the caller may ask to borrow. A row gets a "Request to
   * borrow" link only when its id is listed here, so the default markup holds no
   * id. The link is a convenience: the server refuses a request on the caller's
   * own tool, a removed tool or a bad range whatever this view shows.
   */
  requestableIds?: readonly string[];
};

/*
 * Presentation only. Rows are read by field name, so extra properties (for
 * example an id or anything private) are never rendered. Availability is shown
 * in words, not by colour alone.
 */
export function ToolListView({ state, category, onCategoryChange, requestableIds }: Props) {
  const showFilter = state.kind === "loading" || state.kind === "error" || state.kind === "ready";
  return (
    <section aria-labelledby="tools-heading" aria-busy={state.kind === "loading"}>
      <h1 id="tools-heading">Browse tools</h1>
      <p>
        Availability is for today only and does not reserve a tool for a future date.
      </p>
      {showFilter ? (
        <div className="filter-bar">
          <label htmlFor="tool-category-filter">Category</label>
          <select
            id="tool-category-filter"
            value={category}
            onChange={(event) => onCategoryChange(event.target.value)}
          >
            <option value="">All categories</option>
            {TOOL_CATEGORIES.map((value) => (
              <option key={value} value={value}>
                {labelFor(value)}
              </option>
            ))}
          </select>
        </div>
      ) : null}
      <Body state={state} category={category} requestableIds={requestableIds} />
    </section>
  );
}

function Body({
  state,
  category,
  requestableIds,
}: {
  state: ToolListState;
  category: string;
  requestableIds?: readonly string[];
}) {
  switch (state.kind) {
    case "loading":
      return <p role="status">Loading tools…</p>;
    case "unavailable":
      return <p role="status">The list of tools can&apos;t be shown right now.</p>;
    case "signed-out":
      return (
        <p role="alert">
          Your session has ended. Please <Link href="/sign-in">sign in</Link> again to see tools.
        </p>
      );
    case "error":
      return (
        <>
          <p role="alert">Could not load the tools. Please try again later.</p>
          <RetryButton />
        </>
      );
    case "ready": {
      if (state.tools.length === 0) {
        return (
          <p role="status">
            {category === "" ? (
              <>
                No tools are listed yet. Check back soon, or share one of yours from{" "}
                <Link href="/my-listings">My listings</Link>.
              </>
            ) : (
              "No tools in this category right now. Choose All categories to see every tool."
            )}
          </p>
        );
      }
      const count = state.tools.length;
      return (
        <>
          <p role="status" className="filter-count">{`${count} ${count === 1 ? "tool" : "tools"} shown.`}</p>
          <ul className="tools-grid" aria-label="Tools">
            {state.tools.map((tool) => (
              <li key={tool.id} className="tool-card">
                <strong className="tool-card-name">{tool.name}</strong>
                <div className="tool-card-meta">
                  <span className="badge badge-category">{`Category: ${labelFor(tool.category)}`}</span>
                  <span className="badge badge-condition">{`Condition: ${labelFor(tool.condition)}`}</span>
                  <span className={`badge ${tool.available ? "badge-available" : "badge-unavailable"}`}>
                    {tool.available ? "Available today" : "Not available today"}
                  </span>
                </div>
                {tool.description === "" ? null : (
                  <p className="tool-card-desc" style={{ whiteSpace: "pre-line" }}>{tool.description}</p>
                )}
                {requestableIds?.includes(tool.id) ? (
                  <div className="tool-card-action">
                    <Link
                      href={`/tools/${encodeURIComponent(tool.id)}/request`}
                      aria-label={`Request to borrow ${tool.name}`}
                      className="btn-request"
                    >
                      Request to borrow
                    </Link>
                  </div>
                ) : null}
              </li>
            ))}
          </ul>
        </>
      );
    }
  }
}
