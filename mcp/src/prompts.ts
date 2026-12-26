import type { McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';

export function registerPrompts(server: McpServer): void {
    server.registerPrompt('pool-overview', {
        title: 'Pool overview',
        description: 'Summarize the current pool, spa, heating and weather state.'
    }, () => ({
        messages: [{
            role: 'user' as const,
            content: {
                type: 'text' as const,
                text: 'Read pool://status, pool://tasks, pool://heating and pool://weather. Summarize temperatures, which pumps and heaters are on, water flow, and anything that looks wrong.'
            }
        }]
    }));

    server.registerPrompt('spa-ready', {
        title: 'Spa ready',
        description: 'Say whether the spa is ready, heating, or idle, and what to do next.',
        argsSchema: z.object({
            readyAt: z.string().optional().describe('optional ISO 8601 time the spa should be ready')
        })
    }, ({ readyAt }) => ({
        messages: [{
            role: 'user' as const,
            content: {
                type: 'text' as const,
                text: readyAt
                    ? `Read pool://tasks and pool://heating. The spa should be ready at ${readyAt}. Say whether preheat is on or scheduled, the spa temperature versus setpoint, and the estimate if one is present.`
                    : 'Read pool://tasks and pool://heating. Say whether the spa is ready, heating, scheduled, or idle, with the spa temperature, setpoint and estimate.'
            }
        }]
    }));

    server.registerPrompt('heating-status', {
        title: 'Heating status',
        description: 'Explain what the heater and heat pump are doing right now.'
    }, () => ({
        messages: [{
            role: 'user' as const,
            content: {
                type: 'text' as const,
                text: 'Read pool://heating and pool://status. Explain which body is being heated, whether the heater and heat pump are enabled or firing, the setpoints, and the estimate if heating is under way.'
            }
        }]
    }));
}
