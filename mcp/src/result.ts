import { PoolApiError, type Json } from './pool-client.js';

export type ToolTextResult = {
    content: Array<{ type: 'text'; text: string }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
};

export function jsonResult(value: Json): ToolTextResult {
    const structured = value !== null && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown>
        : { value };
    return {
        content: [{ type: 'text', text: JSON.stringify(value, null, 2) }],
        structuredContent: structured
    };
}

export function errorResult(message: string): ToolTextResult {
    return {
        content: [{ type: 'text', text: message }],
        isError: true
    };
}

export function fromUnknownError(error: unknown): ToolTextResult {
    if (error instanceof PoolApiError) {
        const detail = typeof error.body === 'object' && error.body && !Array.isArray(error.body)
            && typeof (error.body as { message?: unknown }).message === 'string'
            ? (error.body as { message: string }).message
            : error.text || error.message;
        return errorResult(`${error.message.split(' failed')[0]} failed (${error.status}): ${detail}`);
    }
    return errorResult(error instanceof Error ? error.message : String(error));
}

export async function runTool(work: () => Promise<Json>): Promise<ToolTextResult> {
    try {
        return jsonResult(await work());
    } catch (error) {
        return fromUnknownError(error);
    }
}
