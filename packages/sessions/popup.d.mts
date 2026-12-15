/** A projects folder to scan; `meta` is a Cowork session's metadata file (title only), or null. */
export type TranscriptRoot = string | { root: string; meta: string | null };
export function coworkRoots(bases?: string[]): { root: string; meta: string }[];
export function recentTranscripts(roots: TranscriptRoot | TranscriptRoot[], now?: number): { file: string; st: import("node:fs").Stats; meta: string | null }[];
export function buildState(roots: TranscriptRoot | TranscriptRoot[], opts?: { session?: string | null; now?: number; ctxWarn?: number; runsPath?: string | null; baseline?: number; dataDir?: string | null }): Record<string, any>;
export function healthState(path: string, opts?: { baseline?: number; model?: string | null }): Record<string, any>;
export type SetupPaths = { node: string; script: string; envFile: string; dataDir: string };
export function startPopup(args?: string[], opts?: { setup?: SetupPaths | null }): void;
export function openWindow(url: string): void;
export const PANEL_WIDTH: number;
type Rect = { x: number; y: number; w: number; h: number };
export function dockBounds(screen: { frame: Rect; visible: Rect } | null | undefined, width?: number): Rect | null;
export const VERSION: string;
export const MAX_BODY: number;
export const CSP: string;
export const tokenFile: (port: number) => string;
export function safeEqual(a: unknown, b: unknown): boolean;
export function readJson(req: import("node:stream").Readable, limit?: number): Promise<Record<string, any>>;
export function gate(req: { method?: string; host?: string; origin?: string; token?: string | string[]; contentType?: string; custom?: string }, ctx: { port: number; tokenValue: string }): number | null;
