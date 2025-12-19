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
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

type TextAreaStatus = "empty" | "valid" | "invalid";
type TextAreaItem = { id: string; value: string; status: TextAreaStatus };
type FeedbackKind = "copy" | "add";

const createId = () =>
	typeof crypto !== "undefined" && "randomUUID" in crypto
		? crypto.randomUUID()
		: `id_${Date.now()}_${Math.random().toString(16).slice(2)}`;

const debounceMs = 150;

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

const CopyIcon = ({ className }: { className?: string }) => (
	<svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
		<path
			d="M9 9h10v12H9V9Z"
			stroke="currentColor"
			strokeWidth="1.8"
			strokeLinejoin="round"
		/>
		<path
			d="M5 15H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v1"
			stroke="currentColor"
			strokeWidth="1.8"
			strokeLinecap="round"
		/>
	</svg>
);

const PlusIcon = ({ className }: { className?: string }) => (
	<svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
		<path
			d="M12 5v14M5 12h14"
			stroke="currentColor"
			strokeWidth="1.8"
			strokeLinecap="round"
		/>
	</svg>
);

const MinusIcon = ({ className }: { className?: string }) => (
	<svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
		<path
			d="M6 12h12"
			stroke="currentColor"
			strokeWidth="1.8"
			strokeLinecap="round"
		/>
	</svg>
);

const CheckIcon = ({ className }: { className?: string }) => (
	<svg viewBox="0 0 24 24" fill="none" aria-hidden="true" className={className}>
		<path
			d="M20 7 10 17l-4-4"
			stroke="currentColor"
			strokeWidth="1.9"
			strokeLinecap="round"
			strokeLinejoin="round"
		/>
	</svg>
);

const stopPointerDown = (event: ReactPointerEvent) => {
	event.preventDefault();
	event.stopPropagation();
};

export default function Home() {
	const [editors, setEditors] = useState<TextAreaItem[]>([
		{ id: createId(), value: "", status: "empty" },
	]);
	const [focusedEditorId, setFocusedEditorId] = useState<string | null>(null);

	const editorsRef = useRef<TextAreaItem[]>(editors);
	useEffect(() => {
		editorsRef.current = editors;
	}, [editors]);

	const debounceTimersById = useRef<Record<string, number | undefined>>({});
	const latestValueById = useRef<Record<string, string>>({});
	const editorViewById = useRef<Record<string, EditorView | undefined>>({});
	const didAutoFocusFirstEditor = useRef(false);
	const pendingAutoFocusEditorId = useRef<string | null>(null);

	// ✅ prevent programmatic formatting from re-triggering debounce / status flip
	const isProgrammaticChangeById = useRef<Record<string, boolean | undefined>>(
		{},
	);

	// UI feedback (show checkmark briefly)
	const [feedbackById, setFeedbackById] = useState<
		Record<string, Partial<Record<FeedbackKind, boolean>>>
	>({});
	const feedbackTimersByKey = useRef<Record<string, number | undefined>>({});

	useEffect(() => {
		return () => {
			Object.values(debounceTimersById.current).forEach((timerId) => {
				if (timerId) window.clearTimeout(timerId);
			});
			Object.values(feedbackTimersByKey.current).forEach((timerId) => {
				if (timerId) window.clearTimeout(timerId);
			});
		};
	}, []);

	const clearDebounceTimer = useCallback((id: string) => {
		const timerId = debounceTimersById.current[id];
		if (timerId) window.clearTimeout(timerId);
		debounceTimersById.current[id] = undefined;
	}, []);

	const flashFeedback = useCallback((id: string, kind: FeedbackKind) => {
		const key = `${id}:${kind}`;
		const existingTimerId = feedbackTimersByKey.current[key];
		if (existingTimerId) window.clearTimeout(existingTimerId);

		setFeedbackById((prev) => ({
			...prev,
			[id]: { ...(prev[id] ?? {}), [kind]: true },
		}));

		feedbackTimersByKey.current[key] = window.setTimeout(() => {
			setFeedbackById((prev) => {
				const nextForId = { ...(prev[id] ?? {}) };
				delete nextForId[kind];
				const next = { ...prev, [id]: nextForId };
				if (Object.keys(nextForId).length === 0) delete next[id];
				return next;
			});
			feedbackTimersByKey.current[key] = undefined;
		}, 750);
	}, []);

	const insertEditorAfter = useCallback((afterId: string) => {
		const newId = createId();
		latestValueById.current[newId] = "";
		pendingAutoFocusEditorId.current = newId;
		setFocusedEditorId(newId);

		setEditors((prev) => {
			const afterIndex = prev.findIndex((e) => e.id === afterId);
			const insertIndex = afterIndex >= 0 ? afterIndex + 1 : prev.length;
			const nextItem: TextAreaItem = { id: newId, value: "", status: "empty" };

			return [
				...prev.slice(0, insertIndex),
				nextItem,
				...prev.slice(insertIndex),
			];
		});
	}, []);

	const removeEditor = useCallback(
		(id: string) => {
			const current = editorsRef.current;
			if (current.length <= 1) return;

			const removeIndex = current.findIndex((e) => e.id === id);
			if (removeIndex < 0) return;

			// cleanup timers/refs
			clearDebounceTimer(id);
			delete latestValueById.current[id];
			delete editorViewById.current[id];
			delete isProgrammaticChangeById.current[id];

			// cleanup feedback timers for this id
			(["copy", "add"] as const).forEach((kind) => {
				const key = `${id}:${kind}`;
				const timerId = feedbackTimersByKey.current[key];
				if (timerId) window.clearTimeout(timerId);
				delete feedbackTimersByKey.current[key];
			});
			setFeedbackById((prev) => {
				const next = { ...prev };
				delete next[id];
				return next;
			});

			const nextEditors = current.filter((e) => e.id !== id);
			setEditors(nextEditors);

			if (focusedEditorId === id) {
				const fallbackId =
					current[removeIndex + 1]?.id ??
					current[removeIndex - 1]?.id ??
					nextEditors[0]?.id ??
					null;

				if (fallbackId) {
					pendingAutoFocusEditorId.current = fallbackId;
					setFocusedEditorId(fallbackId);
				} else {
					setFocusedEditorId(null);
				}
			}
		},
		[clearDebounceTimer, focusedEditorId],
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
			const view = editorViewById.current[id];
			if (!view) return;

			isProgrammaticChangeById.current[id] = true;

			view.dispatch({
				changes: { from: 0, to: view.state.doc.length, insert: formatted },
				selection: { anchor: formatted.length },
			});
		},
		[],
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

			latestValueById.current[id] = result.formatted;
			setEditors((prev) =>
				prev.map((e) =>
					e.id === id ? { ...e, status: "valid", value: result.formatted } : e,
				),
			);
		},
		[applyFormattedToEditorView],
	);

	const updateEditorValue = useCallback(
		(id: string, nextValue: string) => {
			latestValueById.current[id] = nextValue;

			if (isProgrammaticChangeById.current[id]) {
				isProgrammaticChangeById.current[id] = undefined;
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

			debounceTimersById.current[id] = window.setTimeout(() => {
				if (latestValueById.current[id] !== scheduledValue) return;
				lintAndMaybeFormat(id, scheduledValue);
			}, debounceMs);
		},
		[clearDebounceTimer, lintAndMaybeFormat],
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
									const view = editorViewById.current[item.id];
									if (!view) return;
									view.focus();
									view.dispatch({
										selection: { anchor: view.state.doc.length },
									});
								}
							}}
						>
							{/* Overlay controls: Copy | - | +  (no "-" on first pane) */}
							<div className="absolute right-2 top-2 z-[999999] flex items-center gap-2 pointer-events-auto">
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
										if (editors.length > 4) return;
										insertEditorAfter(item.id);
										flashFeedback(item.id, "add");
									}}
									disabled={editors.length >= 5}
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
										editorViewById.current[item.id] = view;

										const shouldAutoFocus =
											pendingAutoFocusEditorId.current === item.id ||
											(!didAutoFocusFirstEditor.current && index === 0);

										if (shouldAutoFocus) {
											if (index === 0) didAutoFocusFirstEditor.current = true;
											pendingAutoFocusEditorId.current = null;

											queueMicrotask(() => {
												view.focus();
												setFocusedEditorId(item.id);
											});
										}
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
