/* eslint-disable */
/**
 * Generated `api` utility.
 *
 * THIS CODE IS AUTOMATICALLY GENERATED.
 *
 * To regenerate, run `npx convex dev`.
 * @module
 */

import type * as admin from "../admin.js";
import type * as automation from "../automation.js";
import type * as crons from "../crons.js";
import type * as domain_authorization from "../domain/authorization.js";
import type * as domain_automationContract from "../domain/automationContract.js";
import type * as domain_availability from "../domain/availability.js";
import type * as domain_canonicalJson from "../domain/canonicalJson.js";
import type * as domain_catalog from "../domain/catalog.js";
import type * as domain_dates from "../domain/dates.js";
import type * as domain_dispatch from "../domain/dispatch.js";
import type * as domain_errors from "../domain/errors.js";
import type * as domain_events from "../domain/events.js";
import type * as domain_listing from "../domain/listing.js";
import type * as domain_overdue from "../domain/overdue.js";
import type * as domain_stateMachine from "../domain/stateMachine.js";
import type * as domain_text from "../domain/text.js";
import type * as http from "../http.js";
import type * as lib_identity from "../lib/identity.js";
import type * as lib_outbox from "../lib/outbox.js";
import type * as lib_signatures from "../lib/signatures.js";
import type * as lib_validators from "../lib/validators.js";
import type * as loans from "../loans.js";
import type * as publicTools from "../publicTools.js";
import type * as requests from "../requests.js";
import type * as tools from "../tools.js";

import type {
  ApiFromModules,
  FilterApi,
  FunctionReference,
} from "convex/server";

declare const fullApi: ApiFromModules<{
  admin: typeof admin;
  automation: typeof automation;
  crons: typeof crons;
  "domain/authorization": typeof domain_authorization;
  "domain/automationContract": typeof domain_automationContract;
  "domain/availability": typeof domain_availability;
  "domain/canonicalJson": typeof domain_canonicalJson;
  "domain/catalog": typeof domain_catalog;
  "domain/dates": typeof domain_dates;
  "domain/dispatch": typeof domain_dispatch;
  "domain/errors": typeof domain_errors;
  "domain/events": typeof domain_events;
  "domain/listing": typeof domain_listing;
  "domain/overdue": typeof domain_overdue;
  "domain/stateMachine": typeof domain_stateMachine;
  "domain/text": typeof domain_text;
  http: typeof http;
  "lib/identity": typeof lib_identity;
  "lib/outbox": typeof lib_outbox;
  "lib/signatures": typeof lib_signatures;
  "lib/validators": typeof lib_validators;
  loans: typeof loans;
  publicTools: typeof publicTools;
  requests: typeof requests;
  tools: typeof tools;
}>;

/**
 * A utility for referencing Convex functions in your app's public API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = api.myModule.myFunction;
 * ```
 */
export declare const api: FilterApi<
  typeof fullApi,
  FunctionReference<any, "public">
>;

/**
 * A utility for referencing Convex functions in your app's internal API.
 *
 * Usage:
 * ```js
 * const myFunctionReference = internal.myModule.myFunction;
 * ```
 */
export declare const internal: FilterApi<
  typeof fullApi,
  FunctionReference<any, "internal">
>;

export declare const components: {};
