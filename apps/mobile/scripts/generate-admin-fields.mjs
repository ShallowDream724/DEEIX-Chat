import { readFileSync, writeFileSync } from 'node:fs';

const swagger = JSON.parse(readFileSync(new URL('../../../backend/docs/swagger.json', import.meta.url), 'utf8'));
const destination = new URL('../src/admin/admin-fields.generated.ts', import.meta.url);
const schemaName = (ref) => ref?.split('/').pop();
const mutations = new Map();

for (const [path, methods] of Object.entries(swagger.paths)) {
  if (!path.startsWith('/admin/') || path.startsWith('/admin/settings/') || path === '/admin/settings') continue;
  for (const [method, operation] of Object.entries(methods)) {
    if (!['patch', 'post', 'put'].includes(method)) continue;
    const body = operation.parameters?.find((parameter) => parameter.in === 'body' && parameter.schema?.$ref);
    const schema = swagger.definitions[schemaName(body?.schema.$ref)];
    if (!schema?.properties) continue;
    const fields = Object.entries(schema.properties).map(([name, field]) => {
      const type = field.type ?? swagger.definitions[schemaName(field.$ref)]?.type ?? 'object';
      return {
        name,
        type,
        ...(schema.required?.includes(name) ? { required: true } : {}),
        ...(field.enum ? { choices: field.enum.map(String) } : {}),
        ...(field.items?.type ? { itemType: field.items.type } : {}),
        ...(field.minimum === undefined ? {} : { minimum: field.minimum }),
        ...(field.maximum === undefined ? {} : { maximum: field.maximum }),
        ...(field.minLength === undefined ? {} : { minLength: field.minLength }),
        ...(field.maxLength === undefined ? {} : { maxLength: field.maxLength }),
        ...(field.minItems === undefined ? {} : { minItems: field.minItems }),
        ...(field.maxItems === undefined ? {} : { maxItems: field.maxItems }),
        ...(field['x-nullable'] ? { nullable: true } : {}),
      };
    });
    mutations.set(schemaName(body.schema.$ref), fields);
  }
}

const lines = [...mutations].sort(([a], [b]) => a.localeCompare(b)).map(([name, fields]) =>
  `  ${name}: [\n${fields.map((field) => `    ${JSON.stringify(field)},`).join('\n')}\n  ],`,
);
const source = [
  '// Generated from backend/docs/swagger.json by scripts/generate-admin-fields.mjs.',
  "import type { FieldShape } from './admin-types';",
  '',
  'export const adminFields = {',
  ...lines,
  '} as const satisfies Record<string, readonly FieldShape[]>;',
  '',
].join('\n');
if (process.argv.includes('--check')) {
  if (readFileSync(destination, 'utf8') !== source) {
    process.stderr.write('Mobile administrator request fields are out of date. Run node apps/mobile/scripts/generate-admin-fields.mjs.\n');
    process.exitCode = 1;
  }
} else {
  writeFileSync(destination, source);
}
