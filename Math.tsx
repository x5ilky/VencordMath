import { useEffect, useState } from "@webpack/common";
import { loadKatex } from "./katex";

interface MathProps {
    source: string;
    displayMode?: boolean;
}

export function MathBlock({
    source,
    displayMode = false
}: MathProps) {
    const [html, setHtml] = useState<string | null>(null);
    const [failed, setFailed] = useState(false);

    useEffect(() => {
        let cancelled = false;

        setHtml(null);
        setFailed(false);

        void loadKatex()
            .then(katex => {
                const output = katex.renderToString(source, {
                    displayMode,
                    throwOnError: false,
                    trust: false,
                    strict: "warn"
                });

                if (!cancelled) {
                    setHtml(output);
                }
            })
            .catch(error => {
                console.error("[MathPlugin]", error);

                if (!cancelled) {
                    setFailed(true);
                }
            });

        return () => {
            cancelled = true;
        };
    }, [source, displayMode]);

    if (failed) {
        return <code>{source}</code>;
    }

    if (html === null) {
        return <code>{source}</code>;
    }

    const Tag = displayMode ? "div" : "span";

    return (
        <Tag
            className={
                displayMode
                    ? "vc-katex-display"
                    : "vc-katex-inline"
            }
            dangerouslySetInnerHTML={{ __html: html }}
        />
    );
}
