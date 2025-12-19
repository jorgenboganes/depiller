/** eslint-disable react-hooks/immutability */
"use client";

import { json } from "@codemirror/lang-json";
import {
	HighlightStyle,
	foldGutter,
	foldKeymap,
	syntaxHighlighting,
} from "@codemirror/language";
import { highlightSelectionMatches } from "@codemirror/search";
import {
	EditorView,
	highlightActiveLine,
	highlightActiveLineGutter,
	keymap,
} from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import CodeMirror from "@uiw/react-codemirror";
import type { PointerEvent as ReactPointerEvent } from "react";
import { useCallback, useEffect, useMemo, useState } from "react";
import { CheckIcon, CopyIcon, MinusIcon, PlusIcon } from "./icons/icons";

type TextAreaStatus = "empty" | "valid" | "invalid";
type TextAreaItem = { id: string; value: string; status: TextAreaStatus };
type FeedbackKind = "copy" | "add";

const maxEditors = 5;
const debounceMs = 150;

const createId = () =>
	typeof crypto !== "undefined" && "randomUUID" in crypto
		? crypto.randomUUID()
		: `id_${Date.now()}_${Math.random().toString(16).slice(2)}`;

const formatJson = (
	rawText: string,
): { ok: true; formatted: string } | { ok: false } => {
	try {
		const parsed = JSON.parse(rawText);
		return { ok: true, formatted: JSON.stringify(parsed, null, 2) };
	} catch {
		return { ok: false };
	}
};

const stopPointerDown = (event: ReactPointerEvent) => {
	event.preventDefault();
	event.stopPropagation();
};

/** ===== multi-JSON parse (newline OR | separators, supports quoted-json tokens) ===== */

const isNewlineChar = (char: string) => char === "\n" || char === "\r";

const skipWhitespace = (text: string, startIndex: number) => {
	let index = startIndex;
	while (index < text.length && /\s/.test(text[index] ?? "")) index++;
	return index;
};

const findJsonValueEnd = (text: string, startIndex: number) => {
	const firstChar = text[startIndex];

	// object / array
	if (firstChar === "{" || firstChar === "[") {
		const stack: string[] = [];
		let inString = false;
		let isEscaped = false;

		for (let i = startIndex; i < text.length; i++) {
			const ch = text[i] ?? "";

			if (inString) {
				if (isEscaped) {
					isEscaped = false;
					continue;
				}
				if (ch === "\\") {
					isEscaped = true;
					continue;
				}
				if (ch === '"') inString = false;
				continue;
			}

			if (ch === '"') {
				inString = true;
				continue;
			}

			if (ch === "{" || ch === "[") {
				stack.push(ch);
				continue;
			}

			if (ch === "}" || ch === "]") {
				const open = stack.pop();
				if (!open) throw new Error("Unexpected closing bracket");

				const isMatch =
					(open === "{" && ch === "}") || (open === "[" && ch === "]");
				if (!isMatch) throw new Error("Mismatched brackets");

				if (stack.length === 0) return i + 1; // exclusive
			}
		}

		throw new Error("Unterminated JSON");
	}

	// string (supports JSON \" escapes AND DB/CSV "" escapes)
	if (firstChar === '"') {
		let isEscaped = false;

		for (let i = startIndex + 1; i < text.length; i++) {
			const ch = text[i] ?? "";

			if (isEscaped) {
				isEscaped = false;
				continue;
			}

			if (ch === "\\") {
				isEscaped = true;
				continue;
			}

			if (ch === '"') {
				// DB/CSV escaping: "" means literal quote, not end-of-string
				if ((text[i + 1] ?? "") === '"') {
					i++;
					continue;
				}
				return i + 1;
			}
		}

		throw new Error("Unterminated string");
	}

	// true/false/null
	if (text.startsWith("true", startIndex)) return startIndex + 4;
	if (text.startsWith("false", startIndex)) return startIndex + 5;
	if (text.startsWith("null", startIndex)) return startIndex + 4;

	// number
	const numberMatch = text
		.slice(startIndex)
		.match(/^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/);
	if (numberMatch?.[0]) return startIndex + numberMatch[0].length;

	throw new Error("Not JSON");
};

const extractFormattedJsonDocs = (text: string) => {
	const formattedDocs: string[] = [];

	const parseOne = (raw: string) => {
		// Normal JSON
		try {
			const value = JSON.parse(raw);

			// If it is a JSON string that itself contains JSON, parse inner too
			if (typeof value === "string") {
				try {
					return JSON.parse(value);
				} catch {
					return null;
				}
			}

			return value;
		} catch {
			// DB/CSV-style string token: "{""a"":1}"
			if (raw.startsWith('"') && raw.endsWith('"')) {
				const inner = raw.slice(1, -1).replaceAll('""', '"');
				try {
					return JSON.parse(inner);
				} catch {
					return null;
				}
			}
			return null;
		}
	};

	let index = 0;

	while (true) {
		index = skipWhitespace(text, index);
		if (index >= text.length) break;

		const end = findJsonValueEnd(text, index);
		const raw = text.slice(index, end);

		const parsed = parseOne(raw);
		if (parsed == null) return null;

		formattedDocs.push(JSON.stringify(parsed, null, 2));

		let separatorIndex = end;
		let sawNewline = false;

		while (
			separatorIndex < text.length &&
			/\s/.test(text[separatorIndex] ?? "")
		) {
			if (isNewlineChar(text[separatorIndex] ?? "")) sawNewline = true;
			separatorIndex++;
		}

		if (separatorIndex >= text.length) break;

		// allow | as separator (e.g. "{...}"|"{...}")
		if ((text[separatorIndex] ?? "") === "|") {
			separatorIndex++;
			index = separatorIndex;
			continue;
		}

		// otherwise require newline(s) between docs
		if (!sawNewline) return null;

		index = separatorIndex;
	}

	return formattedDocs.length >= 2 ? formattedDocs : null;
};

export default function Home() {
	const [editors, setEditors] = useState<TextAreaItem[]>(() => [
		{ id: createId(), value: "", status: "empty" },
	]);
	const [focusedEditorId, setFocusedEditorId] = useState<string | null>(null);
	const [autoFocusEditorId, setAutoFocusEditorId] = useState<string | null>(
		null,
	);

	// Mutable stores WITHOUT React refs (no `.current`)
	const debounceTimersById = useMemo(() => new Map<string, number>(), []);
	const latestValueById = useMemo(() => new Map<string, string>(), []);
	const isProgrammaticChangeById = useMemo(
		() => new Map<string, boolean>(),
		[],
	);
	const editorViewById = useMemo(() => new Map<string, EditorView>(), []);
	const feedbackTimersByKey = useMemo(() => new Map<string, number>(), []);

	// UI feedback (show checkmark briefly)
	const [feedbackById, setFeedbackById] = useState<
		Record<string, Partial<Record<FeedbackKind, boolean>>>
	>({});

	useEffect(() => {
		return () => {
			debounceTimersById.forEach((timerId) => window.clearTimeout(timerId));
			feedbackTimersByKey.forEach((timerId) => window.clearTimeout(timerId));
		};
	}, [debounceTimersById, feedbackTimersByKey]);

	const clearDebounceTimer = useCallback(
		(id: string) => {
			const timerId = debounceTimersById.get(id);
			if (timerId) window.clearTimeout(timerId);
			debounceTimersById.delete(id);
		},
		[debounceTimersById],
	);

	const flashFeedback = useCallback(
		(id: string, kind: FeedbackKind) => {
			const key = `${id}:${kind}`;
			const existingTimerId = feedbackTimersByKey.get(key);
			if (existingTimerId) window.clearTimeout(existingTimerId);

			setFeedbackById((prev) => ({
				...prev,
				[id]: { ...(prev[id] ?? {}), [kind]: true },
			}));

			const nextTimerId = window.setTimeout(() => {
				setFeedbackById((prev) => {
					const nextForId = { ...(prev[id] ?? {}) };
					delete nextForId[kind];
					const next = { ...prev, [id]: nextForId };
					if (Object.keys(nextForId).length === 0) delete next[id];
					return next;
				});
				feedbackTimersByKey.delete(key);
			}, 750);

			feedbackTimersByKey.set(key, nextTimerId);
		},
		[feedbackTimersByKey],
	);

	const insertEditorAfter = useCallback(
		(afterId: string) => {
			if (editors.length >= maxEditors) return;

			const newId = createId();
			latestValueById.set(newId, "");
			setAutoFocusEditorId(newId);
			setFocusedEditorId(newId);

			setEditors((prev) => {
				const afterIndex = prev.findIndex((e) => e.id === afterId);
				const insertIndex = afterIndex >= 0 ? afterIndex + 1 : prev.length;
				const nextItem: TextAreaItem = {
					id: newId,
					value: "",
					status: "empty",
				};

				return [
					...prev.slice(0, insertIndex),
					nextItem,
					...prev.slice(insertIndex),
				];
			});
		},
		[editors.length, latestValueById],
	);

	const removeEditor = useCallback(
		(id: string) => {
			if (editors.length <= 1) return;

			const removeIndex = editors.findIndex((e) => e.id === id);
			if (removeIndex < 0) return;

			clearDebounceTimer(id);
			latestValueById.delete(id);
			isProgrammaticChangeById.delete(id);
			editorViewById.delete(id);

			(["copy", "add"] as const).forEach((kind) => {
				const key = `${id}:${kind}`;
				const timerId = feedbackTimersByKey.get(key);
				if (timerId) window.clearTimeout(timerId);
				feedbackTimersByKey.delete(key);
			});

			setFeedbackById((prev) => {
				const next = { ...prev };
				delete next[id];
				return next;
			});

			const nextEditors = editors.filter((e) => e.id !== id);
			setEditors(nextEditors);

			if (focusedEditorId === id) {
				const fallbackId =
					editors[removeIndex + 1]?.id ??
					editors[removeIndex - 1]?.id ??
					nextEditors[0]?.id ??
					null;

				setFocusedEditorId(fallbackId);
				if (fallbackId) {
					const view = editorViewById.get(fallbackId);
					view?.focus();
				}
			}
		},
		[
			clearDebounceTimer,
			editorViewById,
			editors,
			feedbackTimersByKey,
			focusedEditorId,
			isProgrammaticChangeById,
			latestValueById,
		],
	);

	const copyToClipboard = useCallback(async (text: string) => {
		try {
			await navigator.clipboard.writeText(text);
		} catch {
			const textarea = document.createElement("textarea");
			textarea.value = text;
			textarea.setAttribute("readonly", "true");
			textarea.style.position = "fixed";
			textarea.style.left = "-9999px";
			document.body.appendChild(textarea);
			textarea.select();
			document.execCommand("copy");
			document.body.removeChild(textarea);
		}
	}, []);

	const applyFormattedToEditorView = useCallback(
		(id: string, formatted: string) => {
			const view = editorViewById.get(id);
			if (!view) return;

			isProgrammaticChangeById.set(id, true);
			view.dispatch({
				changes: { from: 0, to: view.state.doc.length, insert: formatted },
				selection: { anchor: formatted.length },
			});
		},
		[editorViewById, isProgrammaticChangeById],
	);

	const lintAndMaybeFormat = useCallback(
		(id: string, scheduledValue: string) => {
			const trimmed = scheduledValue.trim();
			if (!trimmed) {
				setEditors((prev) =>
					prev.map((e) => (e.id === id ? { ...e, status: "empty" } : e)),
				);
				return;
			}

			const result = formatJson(trimmed);
			if (!result.ok) {
				setEditors((prev) =>
					prev.map((e) => (e.id === id ? { ...e, status: "invalid" } : e)),
				);
				return;
			}

			applyFormattedToEditorView(id, result.formatted);

			latestValueById.set(id, result.formatted);
			setEditors((prev) =>
				prev.map((e) =>
					e.id === id ? { ...e, status: "valid", value: result.formatted } : e,
				),
			);
		},
		[applyFormattedToEditorView, latestValueById],
	);

	const updateEditorValue = useCallback(
		(id: string, nextValue: string) => {
			latestValueById.set(id, nextValue);

			if (isProgrammaticChangeById.get(id)) {
				isProgrammaticChangeById.delete(id);
				setEditors((prev) =>
					prev.map((e) =>
						e.id === id ? { ...e, value: nextValue, status: "valid" } : e,
					),
				);
				return;
			}

			setEditors((prev) =>
				prev.map((e) =>
					e.id === id
						? {
								...e,
								value: nextValue,
								status: nextValue.trim() ? "invalid" : "empty",
							}
						: e,
				),
			);

			if (!nextValue.trim()) {
				clearDebounceTimer(id);
				return;
			}

			clearDebounceTimer(id);
			const scheduledValue = nextValue;

			const timerId = window.setTimeout(() => {
				if (latestValueById.get(id) !== scheduledValue) return;
				lintAndMaybeFormat(id, scheduledValue);
			}, debounceMs);

			debounceTimersById.set(id, timerId);
		},
		[
			clearDebounceTimer,
			debounceTimersById,
			isProgrammaticChangeById,
			latestValueById,
			lintAndMaybeFormat,
		],
	);

	/** ===== paste split: immediate, inserts NEW panes only ===== */

	const pasteExtensionForEditor = useCallback(
		(editorId: string) =>
			EditorView.domEventHandlers({
				paste: (event: ClipboardEvent, view: EditorView) => {
					const clipboardText =
						event.clipboardData?.getData("text/plain") ?? "";
					const formattedDocs = extractFormattedJsonDocs(clipboardText);
					if (!formattedDocs) return false;

					const additional = formattedDocs.length - 1;
					if (additional <= 0) return false;
					if (editors.length + additional > maxEditors) return false;

					const formattedFirst = formattedDocs[0] ?? "";

					event.preventDefault();
					clearDebounceTimer(editorId);

					// Update first pane immediately + mark as programmatic so onChange won't debounce
					isProgrammaticChangeById.set(editorId, true);
					latestValueById.set(editorId, formattedFirst);

					view.dispatch({
						changes: {
							from: 0,
							to: view.state.doc.length,
							insert: formattedFirst,
						},
						selection: { anchor: formattedFirst.length },
					});

					const newItems: TextAreaItem[] = formattedDocs
						.slice(1)
						.map((formatted) => ({
							id: createId(),
							value: formatted,
							status: "valid",
						}));

					const firstNewId = newItems[0]?.id ?? null;
					if (firstNewId) {
						setAutoFocusEditorId(firstNewId);
						setFocusedEditorId(firstNewId);
					}

					setEditors((prev) => {
						const idx = prev.findIndex((e) => e.id === editorId);
						if (idx < 0) return prev;

						const next = [...prev];
						next[idx] = {
							...next[idx],
							value: formattedFirst,
							status: "valid",
						};
						next.splice(idx + 1, 0, ...newItems);
						return next;
					});

					return true;
				},
			}),
		[
			clearDebounceTimer,
			editors.length,
			isProgrammaticChangeById,
			latestValueById,
		],
	);

	const ringClass = (status: TextAreaStatus) => {
		if (status === "invalid") return "ring-[#C21B12]";
		if (status === "valid") return "ring-[#4ea847]";
		return "ring-gray-400";
	};

	const catppuccinMochaJsonColors = useMemo(() => {
		const style = HighlightStyle.define([
			{ tag: t.propertyName, color: "#365ea0" },
			{ tag: t.string, color: "#4ea847" },
			{ tag: t.number, color: "#ca7f50" },
			{ tag: [t.bool, t.null], color: "#a45ef7" },
			{ tag: t.punctuation, color: "#7f849c" },
		]);
		return syntaxHighlighting(style);
	}, []);

	const catppuccinMochaTheme = useMemo(
		() =>
			EditorView.theme(
				{
					"&": { height: "100%" },
					".cm-editor": {
						position: "relative",
						zIndex: "0",
						height: "100%",
						backgroundColor: "#1e1e2e",
						color: "#3e424f",
					},
					".cm-scroller": {
						position: "relative",
						zIndex: "0",
						height: "100%",
						overflowY: "auto",
						overflowX: "auto",
					},
					".cm-content": {
						minHeight: "100%",
						fontFamily: "inherit",
						fontSize: "12px",
						lineHeight: "1.45",
						padding: "12px",
						caretColor: "#3e424f",
					},
					".cm-selectionLayer": { opacity: "1 !important" },
					".cm-focused .cm-selectionLayer .cm-selectionBackground": {
						backgroundColor: "rgba(137, 180, 250, 0.4) !important",
					},
					".cm-selectionLayer .cm-selectionBackground": {
						backgroundColor: "rgba(137, 180, 250, 0.28) !important",
					},
					".cm-selectionMatch": {
						backgroundColor: "rgba(137, 180, 250, 0.5) !important",
						borderRadius: "4px",
					},
					".cm-selectionMatch-main": {
						backgroundColor: "rgba(137, 180, 250, 0.26) !important",
						borderRadius: "4px",
					},
					".cm-gutters": {
						backgroundColor: "#eaeaf9",
						color: "#7f849c",
						borderRight: "1px solid #313244",
						fontSize: "11px",
					},
					".cm-gutterElement": { color: "#7f849c" },
					".cm-activeLine": { backgroundColor: "rgba(137, 180, 250, 0.12)" },
					".cm-activeLineGutter": {
						backgroundColor: "rgba(137, 180, 250, 0.4)",
					},
					".cm-cursor": { borderLeftWidth: "3px" },
					".cm-foldGutter .cm-gutterElement": { cursor: "pointer" },
					".cm-foldPlaceholder": {
						backgroundColor: "rgba(137, 180, 250, 0.12)",
						border: "1px solid rgba(137, 180, 250, 0.25)",
						borderRadius: "6px",
						padding: "0 6px",
					},
					".cm-scroller::-webkit-scrollbar": { width: "10px", height: "10px" },
					".cm-scroller::-webkit-scrollbar-track": {
						background: "transparent",
					},
					".cm-scroller::-webkit-scrollbar-thumb": {
						backgroundColor: "#45475a",
						borderRadius: "999px",
						border: "2px solid transparent",
						backgroundClip: "content-box",
					},
					".cm-scroller::-webkit-scrollbar-thumb:hover": {
						backgroundColor: "#585b70",
					},
				},
				{ dark: true },
			),
		[],
	);

	const activeLineExtensions = useMemo(
		() => [highlightActiveLine(), highlightActiveLineGutter()],
		[],
	);

	const foldingExtensions = useMemo(
		() => [foldGutter(), keymap.of(foldKeymap)],
		[],
	);

	const selectionMatches = useMemo(() => highlightSelectionMatches(), []);

	const iconButtonClass =
		"cursor-pointer rounded-lg bg-gray-100 p-2 ring-2 ring-gray-400 hover:bg-gray-200 disabled:opacity-40";

	return (
		<div className="h-full min-h-0">
			<div className="flex h-full min-h-0 w-full gap-6">
				{editors.map((item, index) => {
					const isNonEmpty = item.value.trim().length > 0;
					const isFocused = focusedEditorId === item.id;
					const showActiveLine = isFocused && isNonEmpty;

					const copyIsChecked = Boolean(feedbackById[item.id]?.copy);

					return (
						<div
							key={item.id}
							className={[
								"relative min-w-0 flex-1 min-h-0 h-full overflow-hidden rounded-xl ring-2 cursor-text",
								isFocused ? "ring-blue-400" : ringClass(item.status),
							].join(" ")}
							onPointerDown={(event) => {
								if (event.button !== 0) return;

								const target = event.target as HTMLElement;
								const clickedInsideEditor = Boolean(
									target.closest(".cm-editor"),
								);

								if (!clickedInsideEditor) {
									event.preventDefault();
									const view = editorViewById.get(item.id);
									if (!view) return;
									view.focus();
									view.dispatch({
										selection: { anchor: view.state.doc.length },
									});
								}
							}}
						>
							<div className="absolute right-2 top-2 z-999999 flex items-center gap-2 pointer-events-auto">
								<button
									type="button"
									onPointerDown={stopPointerDown}
									onClick={async () => {
										await copyToClipboard(item.value);
										flashFeedback(item.id, "copy");
									}}
									className={iconButtonClass}
									aria-label="Copy"
									title="Copy"
								>
									{copyIsChecked ? (
										<CheckIcon className="h-4 w-4" />
									) : (
										<CopyIcon className="h-4 w-4" />
									)}
								</button>

								{editors.length !== 1 && (
									<button
										type="button"
										onPointerDown={stopPointerDown}
										onClick={() => removeEditor(item.id)}
										className={iconButtonClass}
										aria-label="Remove pane"
										title="Remove pane"
									>
										<MinusIcon className="h-4 w-4" />
									</button>
								)}

								<button
									type="button"
									onPointerDown={stopPointerDown}
									onClick={() => {
										if (editors.length >= maxEditors) return;
										insertEditorAfter(item.id);
										flashFeedback(item.id, "add");
									}}
									disabled={editors.length >= maxEditors}
									className={iconButtonClass}
									aria-label="Add pane to the right"
									title="Add pane to the right"
								>
									<PlusIcon className="h-4 w-4" />
								</button>
							</div>

							<div className="relative z-0 h-full min-h-0">
								<CodeMirror
									value={item.value}
									height="100%"
									minHeight="100%"
									maxHeight="100%"
									className="h-full min-h-0"
									style={{ height: "100%" }}
									onCreateEditor={(view) => {
										// NO refs touched here. Also delay focus until after mount.
										window.setTimeout(() => {
											editorViewById.set(item.id, view);

											setAutoFocusEditorId((pendingId) => {
												if (pendingId !== item.id) return pendingId;
												view.focus();
												setFocusedEditorId(item.id);
												return null;
											});
										}, 0);
									}}
									onFocus={() => setFocusedEditorId(item.id)}
									onBlur={() =>
										setFocusedEditorId((prev) =>
											prev === item.id ? null : prev,
										)
									}
									onChange={(nextValue) =>
										updateEditorValue(item.id, nextValue)
									}
									extensions={[
										json(),
										catppuccinMochaTheme,
										catppuccinMochaJsonColors,
										selectionMatches,
										...foldingExtensions,
										...(showActiveLine ? activeLineExtensions : []),
										pasteExtensionForEditor(item.id),
									]}
									basicSetup={{
										lineNumbers: true,
										foldGutter: false,
										autocompletion: false,
										highlightActiveLine: false,
										highlightActiveLineGutter: false,
									}}
								/>
							</div>
						</div>
					);
				})}
			</div>
		</div>
	);
}
