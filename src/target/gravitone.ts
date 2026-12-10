// HTTP client for Gravitone's dev play door. WP3 implements; the signature is the contract.
import type { FetchLike } from "../scoring/lighttrack.js";
import type { TargetClient } from "./types.js";

export interface GravitoneClientOptions { baseUrl: string; fetch?: FetchLike; timeoutMs?: number }

export function gravitoneClient(_o: GravitoneClientOptions): TargetClient {
  throw new Error("gravitoneClient: not implemented (WP3)");
}
