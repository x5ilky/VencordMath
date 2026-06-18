import { NavContextMenuPatchCallback } from "@api/ContextMenu";
import * as DataStore from "@api/DataStore";
import definePlugin from "@utils/types";
import { type Message } from "@vencord/discord-types";
import { Menu, Parser, showToast, Toasts } from "@webpack/common";
import { React } from "@webpack/common/react";
import { MathBlock } from "./Math";

interface MessageRenderProps {
    message: Message;
    [key: string]: unknown;
}

type OverrideMode = "latex" | "plain";

interface RenderOverride {
    start: number;
    end: number;
    mode: OverrideMode;
    displayMode?: boolean;
}

interface StoredMessageOverrides {
    content: string;
    overrides: RenderOverride[];
}

type StoredOverrides = Record<string, StoredMessageOverrides>;

type RenderToken =
    | {
        kind: "plain";
        start: number;
        end: number;
        text: string;
        parseMarkdown: boolean;
    }
    | {
        kind: "latex";
        start: number;
        end: number;
        source: string;
        displayMode: boolean;
    };

type ContextTarget =
    | {
        kind: "selection";
        messageKey: string;
        start: number;
        end: number;
        timestamp: number;
    }
    | {
        kind: "latex";
        messageKey: string;
        start: number;
        end: number;
        timestamp: number;
    };

const STORE_KEY = "VencordMath.renderOverrides.v1";
const CONTEXT_TARGET_MAX_AGE_MS = 5_000;
const LATEX_PATTERN = /\$[^$\n]+?\$|\\\[[\s\S]+?\\\]/g;

let storedOverrides: StoredOverrides = {};
let lastContextTarget: ContextTarget | null = null;

const overrideListeners = new Set<() => void>();

function messageKey(message: Message): string {
    return `${message.channel_id}:${message.id}`;
}

function emitOverridesChanged(): void {
    for (const listener of overrideListeners) listener();
}

function subscribeOverrides(listener: () => void): () => void {
    overrideListeners.add(listener);
    return () => {
        overrideListeners.delete(listener);
    };
}

function useOverridesVersion(): void {
    const [, rerender] = React.useReducer((version: number) => version + 1, 0);

    React.useEffect(() => subscribeOverrides(rerender), []);
}

function getOverrides(message: Message): RenderOverride[] {
    const saved = storedOverrides[messageKey(message)];
    if (!saved || saved.content !== message.content) return [];

    return saved.overrides
        .filter(override =>
            Number.isInteger(override.start) &&
            Number.isInteger(override.end) &&
            override.start >= 0 &&
            override.start < override.end &&
            override.end <= message.content.length
        )
        .sort((a, b) => a.start - b.start || a.end - b.end);
}

function saveOverrides(): void {
    void DataStore.set(STORE_KEY, storedOverrides);
    emitOverridesChanged();
}

function setOverride(message: Message, nextOverride: RenderOverride): void {
    const key = messageKey(message);
    const current = getOverrides(message);

    const nonOverlapping = current.filter(override =>
        override.end <= nextOverride.start || override.start >= nextOverride.end
    );

    storedOverrides = {
        ...storedOverrides,
        [key]: {
            content: message.content,
            overrides: [...nonOverlapping, nextOverride]
                .sort((a, b) => a.start - b.start || a.end - b.end)
        }
    };

    saveOverrides();
}

function clearOverrides(message: Message): void {
    const key = messageKey(message);
    if (!(key in storedOverrides)) return;

    const { [key]: _, ...remaining } = storedOverrides;
    storedOverrides = remaining;
    saveOverrides();
}

function pushPlainToken(
    tokens: RenderToken[],
    content: string,
    start: number,
    end: number,
    parseMarkdown = true
): void {
    if (start >= end) return;

    tokens.push({
        kind: "plain",
        start,
        end,
        text: content.slice(start, end),
        parseMarkdown
    });
}

function tokenizeAutomaticLatex(
    tokens: RenderToken[],
    content: string,
    start: number,
    end: number
): void {
    const text = content.slice(start, end);
    const pattern = new RegExp(LATEX_PATTERN.source, "g");
    let cursor = 0;

    for (const match of text.matchAll(pattern)) {
        const localStart = match.index ?? 0;
        const raw = match[0];
        const tokenStart = start + localStart;
        const tokenEnd = tokenStart + raw.length;

        pushPlainToken(tokens, content, start + cursor, tokenStart);

        if (raw.startsWith("$")) {
            tokens.push({
                kind: "latex",
                start: tokenStart,
                end: tokenEnd,
                source: raw.slice(1, -1).trim(),
                displayMode: false
            });
        } else {
            tokens.push({
                kind: "latex",
                start: tokenStart,
                end: tokenEnd,
                source: raw.slice(2, -2).trim(),
                displayMode: true
            });
        }

        cursor = localStart + raw.length;
    }

    pushPlainToken(tokens, content, start + cursor, end);
}

function tokenizeMessage(message: Message): RenderToken[] {
    const content = message.content;
    const overrides = getOverrides(message);
    const tokens: RenderToken[] = [];
    let cursor = 0;

    for (const override of overrides) {
        if (override.start < cursor) continue;

        tokenizeAutomaticLatex(tokens, content, cursor, override.start);

        if (override.mode === "plain") {
            pushPlainToken(tokens, content, override.start, override.end, false);
        } else {
            tokens.push({
                kind: "latex",
                start: override.start,
                end: override.end,
                source: content.slice(override.start, override.end).trim(),
                displayMode: override.displayMode ?? content.slice(override.start, override.end).includes("\n")
            });
        }

        cursor = override.end;
    }

    tokenizeAutomaticLatex(tokens, content, cursor, content.length);
    return tokens;
}

function findUniqueRange(text: string, selectedText: string, start = 0, end = text.length): [number, number] | null {
    if (!selectedText) return null;

    const area = text.slice(start, end);
    const localStart = area.indexOf(selectedText);
    if (localStart === -1) return null;
    if (area.indexOf(selectedText, localStart + selectedText.length) !== -1) return null;

    const absoluteStart = start + localStart;
    return [absoluteStart, absoluteStart + selectedText.length];
}

function capturePlainContextTarget(message: Message, token: Extract<RenderToken, { kind: "plain" }>): void {
    const selectedText = window.getSelection()?.toString() ?? "";
    if (!selectedText) {
        lastContextTarget = null;
        return;
    }

    const localRange = findUniqueRange(message.content, selectedText, token.start, token.end);
    const globalRange = localRange ?? findUniqueRange(message.content, selectedText);

    if (!globalRange) {
        lastContextTarget = null;
        return;
    }

    lastContextTarget = {
        kind: "selection",
        messageKey: messageKey(message),
        start: globalRange[0],
        end: globalRange[1],
        timestamp: Date.now()
    };
}

function captureLatexContextTarget(
    message: Message,
    token: Extract<RenderToken, { kind: "latex" }>
): void {
    lastContextTarget = {
        kind: "latex",
        messageKey: messageKey(message),
        start: token.start,
        end: token.end,
        timestamp: Date.now()
    };
}

function getCurrentContextTarget(message: Message): ContextTarget | null {
    if (!lastContextTarget) return null;
    if (lastContextTarget.messageKey !== messageKey(message)) return null;
    if (Date.now() - lastContextTarget.timestamp > CONTEXT_TARGET_MAX_AGE_MS) return null;

    return lastContextTarget;
}

function ParsedPlainText({
    message,
    token
}: {
    message: Message;
    token: Extract<RenderToken, { kind: "plain" }>;
}) {
    return (
        <span
            style={{ display: "contents" }}
            onContextMenuCapture={() => capturePlainContextTarget(message, token)}
        >
            {token.parseMarkdown
                ? Parser.parse(token.text, true, {
                    channelId: message.channel_id,
                    messageId: message.id,
                    allowLinks: true,
                    allowHeading: true,
                    allowList: true
                })
                : token.text}
        </span>
    );
}

function RenderedLatex({
    message,
    token
}: {
    message: Message;
    token: Extract<RenderToken, { kind: "latex" }>;
}) {
    return (
        <span
            style={{ display: "contents" }}
            onContextMenuCapture={() => captureLatexContextTarget(message, token)}
        >
            <MathBlock
                source={token.source}
                displayMode={token.displayMode}
            />
        </span>
    );
}

function CustomMessage({ message }: { message: Message }) {
    useOverridesVersion();

    return (
        <>
            {tokenizeMessage(message).map((token, index) =>
                token.kind === "latex"
                    ? <RenderedLatex key={`${token.start}:${token.end}:${index}`} message={message} token={token} />
                    : <ParsedPlainText key={`${token.start}:${token.end}:${index}`} message={message} token={token} />
            )}
        </>
    );
}

const patchMessageContextMenu: NavContextMenuPatchCallback = (children, props) => {
    const message = props.message as Message | undefined;
    if (!message) return;

    const target = getCurrentContextTarget(message);
    const hasOverrides = messageKey(message) in storedOverrides;

    if (target?.kind === "selection") {
        children.push(
            <Menu.MenuItem
                id="vc-math-render-selection"
                key="vc-math-render-selection"
                label="Render selection as LaTeX"
                action={() => {
                    const source = message.content.slice(target.start, target.end);

                    setOverride(message, {
                        start: target.start,
                        end: target.end,
                        mode: "latex",
                        displayMode: source.includes("\n")
                    });

                    showToast("Selection will be rendered as LaTeX", Toasts.Type.SUCCESS);
                }}
            />
        );
    }

    if (target?.kind === "latex") {
        children.push(
            <Menu.MenuItem
                id="vc-math-render-plain"
                key="vc-math-render-plain"
                label="Render this as plain text"
                action={() => {
                    setOverride(message, {
                        start: target.start,
                        end: target.end,
                        mode: "plain"
                    });

                    showToast("Formula will be rendered as plain text", Toasts.Type.SUCCESS);
                }}
            />
        );
    }

    if (hasOverrides) {
        children.push(
            <Menu.MenuItem
                id="vc-math-clear-overrides"
                key="vc-math-clear-overrides"
                label="Clear local math overrides"
                color="danger"
                action={() => {
                    clearOverrides(message);
                    showToast("Cleared local math overrides", Toasts.Type.SUCCESS);
                }}
            />
        );
    }
};

function shouldReplaceMessage(): boolean {
    return true;
}

export default definePlugin({
    name: "VencordMath",
    description: "Renders inline/block LaTeX in Discord",
    authors: [{
        name: "s.lky",
        id: 728498219889459255n
    }],

    patches: [
        {
            find: ".SEND_FAILED,",
            replacement: {
                match: /(\]:\i.isUnsupported.{0,20}?,children:)\[/,
                replace:
                    "$1$self.shouldReplaceMessage(arguments[0])" +
                    "?[$self.renderCustomMessage(arguments[0])]" +
                    ":["
            }
        }
    ],

    contextMenus: {
        message: patchMessageContextMenu
    },

    async start() {
        const saved = await DataStore.get<StoredOverrides>(STORE_KEY);
        storedOverrides = saved && typeof saved === "object" ? saved : {};
        emitOverridesChanged();
    },

    shouldReplaceMessage,
    renderCustomMessage(props: MessageRenderProps) {
        return <CustomMessage message={props.message} />;
    }
});
