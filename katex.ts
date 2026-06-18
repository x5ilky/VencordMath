interface KatexOptions {
    displayMode?: boolean;
    throwOnError?: boolean;
    trust?: boolean;
    strict?: "ignore" | "warn" | "error";
}

interface KatexApi {
    renderToString(
        source: string,
        options?: KatexOptions
    ): string;
}

const KATEX_VERSION = "0.17.0";

const KATEX_SCRIPT =
    `https://cdn.jsdelivr.net/npm/katex@${KATEX_VERSION}/dist/katex.min.js`;

const KATEX_STYLES =
    `https://cdn.jsdelivr.net/npm/katex@${KATEX_VERSION}/dist/katex.min.css`;

let katexPromise: Promise<KatexApi> | null = null;

function loadStyles(): void {
    if (document.querySelector("#vc-katex-styles")) {
        return;
    }

    const link = document.createElement("link");

    link.id = "vc-katex-styles";
    link.rel = "stylesheet";
    link.href = KATEX_STYLES;
    link.crossOrigin = "anonymous";

    document.head.appendChild(link);
}

export function loadKatex(): Promise<KatexApi> {
    if (window.katex) {
        return Promise.resolve(window.katex);
    }

    if (katexPromise) {
        return katexPromise;
    }

    loadStyles();

    katexPromise = new Promise((resolve, reject) => {
        const existing =
            document.querySelector<HTMLScriptElement>(
                "#vc-katex-script"
            );

        if (existing) {
            existing.addEventListener("load", () => {
                if (window.katex) {
                    resolve(window.katex);
                } else {
                    reject(
                        new Error("KaTeX loaded without a global API")
                    );
                }
            });

            existing.addEventListener("error", () => {
                reject(new Error("Failed to load KaTeX"));
            });

            return;
        }

        const script = document.createElement("script");

        script.id = "vc-katex-script";
        script.src = KATEX_SCRIPT;
        script.crossOrigin = "anonymous";

        script.onload = () => {
            if (window.katex) {
                resolve(window.katex);
            } else {
                reject(
                    new Error("KaTeX loaded without a global API")
                );
            }
        };

        script.onerror = () => {
            katexPromise = null;
            reject(new Error("Failed to load KaTeX"));
        };

        document.head.appendChild(script);
    });

    return katexPromise;
}
