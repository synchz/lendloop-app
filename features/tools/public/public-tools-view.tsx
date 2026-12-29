import { RetryButton } from "@/components/retry-button";

export type PublicToolRow = { name: string; category: string };

export type PublicToolsState =
  | { kind: "loading" }
  | { kind: "unavailable" }
  | { kind: "error" }
  | { kind: "ready"; tools: readonly PublicToolRow[] };

/*
 * Presentation only. It shows the name and category of each row and nothing
 * else: fields are read by name, so extra properties are never rendered.
 */
export function PublicToolsView({ state }: { state: PublicToolsState }) {
  return (
    <section aria-labelledby="available-tools-heading" aria-busy={state.kind === "loading"}>
      <h2 id="available-tools-heading">Currently available tools</h2>
      <p>
        Currently available means free to borrow today. It does not reserve a tool for a future
        date.
      </p>
      <Body state={state} />
    </section>
  );
}

function Body({ state }: { state: PublicToolsState }) {
  switch (state.kind) {
    case "loading":
      return <p role="status">Loading available tools…</p>;
    case "unavailable":
      return <p role="status">The list of available tools can&apos;t be shown right now.</p>;
    case "error":
      return (
        <>
          <p role="alert">Could not load the available tools. Please try again later.</p>
          <RetryButton />
        </>
      );
    case "ready":
      if (state.tools.length === 0) {
        return <p role="status">No tools are available right now. Please check back soon.</p>;
      }
      return (
        <ul className="tools-grid" aria-label="Available tools">
          {state.tools.map((tool, index) => (
            <li key={index} className="tool-card">
              <strong className="tool-card-name">{tool.name}</strong>
              <div className="tool-card-meta">
                <span className="badge badge-category">{`Category: ${tool.category}`}</span>
              </div>
            </li>
          ))}
        </ul>
      );
  }
}
