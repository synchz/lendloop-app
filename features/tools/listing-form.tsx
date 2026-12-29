"use client";

import { useState, type FormEvent } from "react";

import { LIMITS, TOOL_CATEGORIES, TOOL_CONDITIONS } from "@/convex/domain/catalog";

import { labelFor } from "./messages";

/** The only fields a listing form sends. The server derives everything else. */
export type ListingValues = {
  name: string;
  category: string;
  condition: string;
  description: string;
};

export const EMPTY_LISTING: ListingValues = {
  name: "",
  category: "tools",
  condition: "good",
  description: "",
};

type Props = {
  /** Prefix for element ids, so two forms on a page never share an id. */
  idPrefix: string;
  mode: "create" | "edit";
  initial: ListingValues;
  busy: boolean;
  /** Message from the server's answer, or null. */
  error: string | null;
  /** Resolves to true when the server accepted the change. */
  onSubmit: (values: ListingValues) => Promise<boolean>;
  onCancel?: () => void;
};

/*
 * Labelled inputs for name, category, condition and short description. Length
 * and text rules are checked by the server, which is the only authority; the
 * form just shows its answer, linked to the fields it concerns. maxLength repeats
 * the server's limits as a hint only. The browser counts UTF-16 code units and the
 * server counts code points after trimming, so for a few characters (emoji, for
 * example) the hint stops typing a little earlier than the server would.
 */
export function ListingForm({ idPrefix, mode, initial, busy, error, onSubmit, onCancel }: Props) {
  const [values, setValues] = useState<ListingValues>(initial);
  const errorId = `${idPrefix}-error`;
  const describedBy = error === null ? undefined : errorId;

  function set(field: keyof ListingValues, value: string) {
    setValues((current) => ({ ...current, [field]: value }));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const accepted = await onSubmit(values);
    if (accepted && mode === "create") setValues(EMPTY_LISTING);
  }

  return (
    <form onSubmit={handleSubmit} aria-label={mode === "create" ? "Add a tool" : "Edit listing"}>
      {error === null ? null : (
        <p id={errorId} role="alert">
          {error}
        </p>
      )}
      <div className="form-row">
        <label htmlFor={`${idPrefix}-name`}>Name</label>
        <input
          id={`${idPrefix}-name`}
          name="name"
          type="text"
          required
          maxLength={LIMITS.TOOL_NAME_MAX}
          value={values.name}
          onChange={(event) => set("name", event.target.value)}
          aria-describedby={describedBy}
        />
      </div>
      <div className="form-row">
        <label htmlFor={`${idPrefix}-category`}>Category</label>
        <select
          id={`${idPrefix}-category`}
          name="category"
          value={values.category}
          onChange={(event) => set("category", event.target.value)}
        >
          {TOOL_CATEGORIES.map((value) => (
            <option key={value} value={value}>
              {labelFor(value)}
            </option>
          ))}
        </select>
      </div>
      <div className="form-row">
        <label htmlFor={`${idPrefix}-condition`}>Condition</label>
        <select
          id={`${idPrefix}-condition`}
          name="condition"
          value={values.condition}
          onChange={(event) => set("condition", event.target.value)}
        >
          {TOOL_CONDITIONS.map((value) => (
            <option key={value} value={value}>
              {labelFor(value)}
            </option>
          ))}
        </select>
      </div>
      <div className="form-row">
        <label htmlFor={`${idPrefix}-description`}>Short description (optional)</label>
        <textarea
          id={`${idPrefix}-description`}
          name="description"
          rows={3}
          maxLength={LIMITS.TOOL_DESCRIPTION_MAX}
          value={values.description}
          onChange={(event) => set("description", event.target.value)}
          aria-describedby={describedBy}
        />
      </div>
      <div className="form-actions">
        <button type="submit" className="btn btn-primary" disabled={busy}>
          {mode === "create" ? "Add tool" : "Save changes"}
        </button>
        {onCancel === undefined ? null : (
          <button type="button" className="btn btn-secondary" onClick={onCancel} disabled={busy}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}
