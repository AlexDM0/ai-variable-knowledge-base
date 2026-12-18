// The corpus's own copy of a template wins over the shipped one, so a corpus can word its prompts itself.
import { join }         from 'path';
import { WORK_ROOT }    from '../../platform/Paths';
import { TOOL_ROOT }    from '../../platform/ToolRoot';
import { TemplateUtil } from '../../utils/TemplateUtil';

export type TemplateName =
  | 'copilot-rules.md.tmpl'
  | 'copilot-prompt.md.tmpl'
  | 'copilot-output-partial.md.tmpl'
  | 'copilot-output-final.md.tmpl'
  | 'copilot-consolidate.md.tmpl'
  | 'copilot-verify.md.tmpl'
  | 'copilot-pack-readme.md.tmpl';

export async function readCopilotTemplate(name: TemplateName): Promise<string> {
  const corpusTemplate = Bun.file(join(WORK_ROOT, '.vkb', 'templates', name));
  if (await corpusTemplate.exists()) return await corpusTemplate.text();
  return await Bun.file(join(TOOL_ROOT, 'templates', name)).text();
}

export async function renderCopilotTemplate(name: TemplateName, variables: Record<string, string>): Promise<string> {
  return TemplateUtil.substituteTemplate(await readCopilotTemplate(name), variables);
}
