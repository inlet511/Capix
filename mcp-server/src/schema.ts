import type { CapixCommand, CapixParam } from './capix-client.js';

/**
 * Convert a Capix command's param spec into a JSON Schema object suitable for
 * an MCP tool's inputSchema. Capix's `object` type is intentionally loose
 * (used for arrays like point lists), so we map it to a permissive schema.
 */
export function paramsToJsonSchema(params: Record<string, CapixParam>): {
  type: 'object';
  properties: Record<string, unknown>;
  required: string[];
} {
  const properties: Record<string, unknown> = {};
  const required: string[] = [];

  for (const [name, spec] of Object.entries(params)) {
    const prop: Record<string, unknown> = { description: spec.description };
    switch (spec.type) {
      case 'string':
        prop.type = 'string';
        if (spec.enum) prop.enum = spec.enum;
        break;
      case 'number':
        prop.type = 'number';
        break;
      case 'integer':
        prop.type = 'integer';
        break;
      case 'boolean':
        prop.type = 'boolean';
        break;
      case 'object':
        // Loose: could be an array (e.g. points) or a nested object.
        // Leaving type unconstrained lets clients pass either.
        break;
    }
    properties[name] = prop;
    if (spec.required) required.push(name);
  }

  return { type: 'object', properties, required };
}

// MCP tool names must match ^[a-zA-Z0-9_-]+$ — Capix command names already do,
// but we namespace them to avoid collisions in clients with many servers.
export function toToolName(command: string): string {
  return `capix_${command}`;
}

export function fromToolName(tool: string): string {
  return tool.startsWith('capix_') ? tool.slice('capix_'.length) : tool;
}

export function commandToTool(cmd: CapixCommand) {
  return {
    name: toToolName(cmd.name),
    description: cmd.description,
    inputSchema: paramsToJsonSchema(cmd.params),
  };
}
