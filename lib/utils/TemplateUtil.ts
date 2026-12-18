/**
 * Replaces every `{{VARIABLE}}` with its entry in `variables`. An unsupplied variable stays verbatim
 * so a reader notices it (and `vkb update` can prefix-match a previous render). `Object.hasOwn`
 * keeps inherited names such as `{{constructor}}` from resolving to prototype members.
 */
function substituteTemplate(template: string, variables: Record<string, string>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (_, key: string) =>
    Object.hasOwn(variables, key) ? variables[key] ?? `{{${key}}}` : `{{${key}}}`,
  );
}

export const TemplateUtil = { substituteTemplate } as const;
