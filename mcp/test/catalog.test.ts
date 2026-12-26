import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
    PROMPT_NAMES,
    READ_TOOLS,
    RESOURCE_URIS,
    WRITE_TOOLS,
    toolNames
} from '../src/catalog.js';

describe('catalog', () => {
    it('keeps tool, resource and prompt names unique', () => {
        const tools = [...READ_TOOLS, ...WRITE_TOOLS];
        assert.equal(new Set(tools).size, tools.length);
        assert.equal(new Set(RESOURCE_URIS).size, RESOURCE_URIS.length);
        assert.equal(new Set(PROMPT_NAMES).size, PROMPT_NAMES.length);
    });

    it('hides write tools unless control is enabled', () => {
        assert.deepEqual(toolNames(false), [...READ_TOOLS]);
        assert.deepEqual(toolNames(true), [...READ_TOOLS, ...WRITE_TOOLS]);
        assert.equal(toolNames(false).some((name) => name.startsWith('set_')), false);
    });

    it('does not expose admin or account-management operations', () => {
        const names = new Set(toolNames(true));
        for (const banned of [
            'factory_reset',
            'restart',
            'list_users',
            'create_user',
            'update_settings',
            'invite_user'
        ]) {
            assert.equal(names.has(banned), false, banned);
        }
    });
});
