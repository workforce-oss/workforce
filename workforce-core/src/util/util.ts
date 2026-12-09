export function slug(str: string): string {
    return str.toLowerCase().replace(/ /g, "-").replace(/[^a-z0-9-]/g, "");
}

export function isCompleteSentence(text?: string): boolean {
    if (!text) {
        return false;
    }
    if (text.trim() === "") {
        return false;
    }
    return text.trimEnd().endsWith(".") || text.trimEnd().endsWith("!") || text.trimEnd().endsWith("?") || text.endsWith("\n");
}

export function isSafeId(id: string): boolean {
    return /^[a-zA-Z0-9_-]+$/.test(id);
}

export function isUuid(id: unknown): id is string {
    return typeof id === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id);
}

/**
 * Returns the trimmed text when it is a non-empty string of at most maxLength
 * characters, otherwise undefined.
 */
export function boundedText(value: unknown, maxLength: number): string | undefined {
    if (typeof value !== "string") {
        return undefined;
    }
    const trimmed = value.trim();
    if (!trimmed || trimmed.length > maxLength) {
        return undefined;
    }
    return trimmed;
}
