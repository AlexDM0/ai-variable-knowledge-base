import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync
} from 'fs';
import { tmpdir }                 from 'os';
import { join }                   from 'path';
import { describe, expect, test } from 'bun:test';

import { directoryLinksTo, fileLinksTo, VKB_OWNED_FILE_MARKER }                                      from '../platform/Platform';
import { BATCH_AGENT_DEFINITION_SOURCE, SKILL_SOURCE }                                               from '../platform/ToolRoot';
import { BATCH_AGENT_DEFINITION_INSTALL_PATH, installSkillIntoWorkingDirectory, SKILL_INSTALL_PATH } from './SkillInstallation';

function scratchMachine(): { workRoot: string; homeDirectory: string } {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'vkb-skill-installation-'));
  const workRoot = join(root, 'corpus with spaces');
  const homeDirectory = join(root, 'home');
  mkdirSync(workRoot, { recursive: true });
  mkdirSync(homeDirectory, { recursive: true });
  return { workRoot, homeDirectory };
}

describe('installSkillIntoWorkingDirectory', () => {
  test('links the skill and the batch agent into the working directory, then reports nothing on a second run', () => {
    const { workRoot, homeDirectory } = scratchMachine();

    const first = installSkillIntoWorkingDirectory({ workRoot, homeDirectory });
    expect(directoryLinksTo(join(workRoot, SKILL_INSTALL_PATH), SKILL_SOURCE)).toBe(true);
    expect(fileLinksTo(join(workRoot, BATCH_AGENT_DEFINITION_INSTALL_PATH), BATCH_AGENT_DEFINITION_SOURCE)).toBe(true);
    expect(first.applied).toHaveLength(2);
    expect(existsSync(join(homeDirectory, '.claude'))).toBe(false);

    expect(installSkillIntoWorkingDirectory({ workRoot, homeDirectory })).toEqual({ applied: [], notices: [] });
  });

  test('removes the global skill link and the global agent link an earlier vkb made', () => {
    const { workRoot, homeDirectory } = scratchMachine();
    const globalSkill = join(homeDirectory, '.claude', 'skills', 'vkb');
    const globalAgentDefinition = join(homeDirectory, '.claude', 'agents', 'vkb-document.md');
    mkdirSync(join(homeDirectory, '.claude', 'skills'), { recursive: true });
    mkdirSync(join(homeDirectory, '.claude', 'agents'), { recursive: true });
    symlinkSync(SKILL_SOURCE, globalSkill);
    symlinkSync(BATCH_AGENT_DEFINITION_SOURCE, globalAgentDefinition);

    const report = installSkillIntoWorkingDirectory({ workRoot, homeDirectory });

    expect(lstatSync(globalSkill, { throwIfNoEntry: false })).toBeUndefined();
    expect(lstatSync(globalAgentDefinition, { throwIfNoEntry: false })).toBeUndefined();
    expect(existsSync(join(SKILL_SOURCE, 'SKILL.md'))).toBe(true);
    expect(existsSync(BATCH_AGENT_DEFINITION_SOURCE)).toBe(true);
    expect(report.applied.filter((line) => line.startsWith('removed the global'))).toHaveLength(2);
  });

  test('removes a copied global skill and a marked agent copy, the Windows fallback', () => {
    const { workRoot, homeDirectory } = scratchMachine();
    const globalSkill = join(homeDirectory, '.claude', 'skills', 'vkb');
    const globalAgentDefinition = join(homeDirectory, '.claude', 'agents', 'vkb-document.md');
    mkdirSync(globalSkill, { recursive: true });
    mkdirSync(join(homeDirectory, '.claude', 'agents'), { recursive: true });
    writeFileSync(join(globalSkill, 'SKILL.md'), '---\nname: vkb\ndescription: an older copy\n---\n');
    writeFileSync(globalAgentDefinition, `---\nname: vkb-document\n---\n<!-- ${VKB_OWNED_FILE_MARKER} -->\n`);

    installSkillIntoWorkingDirectory({ workRoot, homeDirectory });

    expect(existsSync(globalSkill)).toBe(false);
    expect(existsSync(globalAgentDefinition)).toBe(false);
  });

  test('removes a global agent link left dangling by a vkb checkout that moved', () => {
    const { workRoot, homeDirectory } = scratchMachine();
    const globalAgentDefinition = join(homeDirectory, '.claude', 'agents', 'vkb-document.md');
    mkdirSync(join(homeDirectory, '.claude', 'agents'), { recursive: true });
    symlinkSync(join(homeDirectory, 'moved-away', 'vkb', 'skill', 'agents', 'vkb-document.md'), globalAgentDefinition);

    installSkillIntoWorkingDirectory({ workRoot, homeDirectory });

    expect(lstatSync(globalAgentDefinition, { throwIfNoEntry: false })).toBeUndefined();
  });

  test('leaves a global skill and agent definition of the user\'s own under those names alone', () => {
    const { workRoot, homeDirectory } = scratchMachine();
    const globalSkill = join(homeDirectory, '.claude', 'skills', 'vkb');
    const globalAgentDefinition = join(homeDirectory, '.claude', 'agents', 'vkb-document.md');
    mkdirSync(globalSkill, { recursive: true });
    mkdirSync(join(homeDirectory, '.claude', 'agents'), { recursive: true });
    writeFileSync(join(globalSkill, 'SKILL.md'), '---\nname: my-own-notes\n---\n');
    writeFileSync(globalAgentDefinition, '---\nname: vkb-document\n---\nmy own agent\n');

    installSkillIntoWorkingDirectory({ workRoot, homeDirectory });

    expect(readFileSync(join(globalSkill, 'SKILL.md'), 'utf8')).toContain('my-own-notes');
    expect(readFileSync(globalAgentDefinition, 'utf8')).toContain('my own agent');
  });

  test('leaves a working directory\'s own agent definition under vkb\'s name alone and says so', () => {
    const { workRoot, homeDirectory } = scratchMachine();
    const agentDefinitionTarget = join(workRoot, BATCH_AGENT_DEFINITION_INSTALL_PATH);
    mkdirSync(join(workRoot, '.claude', 'agents'), { recursive: true });
    writeFileSync(agentDefinitionTarget, 'a project agent of the user\'s own\n');

    const report = installSkillIntoWorkingDirectory({ workRoot, homeDirectory });

    expect(readFileSync(agentDefinitionTarget, 'utf8')).toBe('a project agent of the user\'s own\n');
    expect(report.notices).toHaveLength(1);
  });
});
