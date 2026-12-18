/**
 * The vkb skill and the batch agent definition live in a working directory's own `.claude/`, so a
 * Claude session loads them only inside a corpus. Earlier versions linked both into `~/.claude/`;
 * those global links are removed here, or every session on the machine would load the skill twice.
 */
import {
  existsSync,
  lstatSync,
  readFileSync,
  readlinkSync,
  unlinkSync
} from 'fs';
import {
  basename,
  dirname,
  join,
  relative
} from 'path';

import {
  directoryLinksTo,
  linkDirectory,
  linkOwnedFile,
  removeDanglingOwnedFileLink,
  removeLinkOrDirectory,
  toPosixPath,
  VKB_OWNED_FILE_MARKER,
} from '../platform/Platform';
import { BATCH_AGENT_DEFINITION_SOURCE, SKILL_SOURCE } from '../platform/ToolRoot';

export const SKILL_INSTALL_PATH = '.claude/skills/vkb';
export const BATCH_AGENT_DEFINITION_INSTALL_PATH = '.claude/agents/vkb-document.md';
/** Machine-local links into a vkb checkout, so a working directory's `.gitignore` lists both. */
export const SKILL_INSTALL_PATHS = [SKILL_INSTALL_PATH, BATCH_AGENT_DEFINITION_INSTALL_PATH];

export interface SkillInstallationReport {
  applied: string[];
  notices: string[];
}

export function installSkillIntoWorkingDirectory(options: { workRoot: string; homeDirectory: string }): SkillInstallationReport {
  const { workRoot, homeDirectory } = options;
  const report: SkillInstallationReport = { applied: [], notices: [] };

  const skillTarget = join(workRoot, SKILL_INSTALL_PATH);
  if (existsSync(join(SKILL_SOURCE, 'SKILL.md')) && !directoryLinksTo(skillTarget, SKILL_SOURCE)) {
    const linkKind = linkDirectory(SKILL_SOURCE, skillTarget);
    report.applied.push(
      linkKind === 'copy'
        ? `Claude skill copied to ${SKILL_INSTALL_PATH} (linking is unavailable here — re-run \`vkb update\` after upgrading vkb)`
        : `Claude skill linked (${linkKind}): ${SKILL_INSTALL_PATH} → ${SKILL_SOURCE}`,
    );
  }

  // `.claude/agents/` may hold the user's own definitions, so a real file vkb cannot prove it wrote is left alone.
  const agentDefinitionTarget = join(workRoot, BATCH_AGENT_DEFINITION_INSTALL_PATH);
  if (existsSync(BATCH_AGENT_DEFINITION_SOURCE)) {
    const installOutcome = linkOwnedFile(BATCH_AGENT_DEFINITION_SOURCE, agentDefinitionTarget);
    if (installOutcome === 'symlink') {
      report.applied.push(`batch agent definition linked: ${BATCH_AGENT_DEFINITION_INSTALL_PATH} → ${BATCH_AGENT_DEFINITION_SOURCE}`);
    } else if (installOutcome === 'copy') {
      report.applied.push(
        `batch agent definition copied to ${BATCH_AGENT_DEFINITION_INSTALL_PATH} (linking is unavailable here — re-run \`vkb update\` after upgrading vkb)`,
      );
    } else if (installOutcome === 'foreign-file-left-alone') {
      // A notice, not a change: otherwise every run would report work and never say "up to date".
      report.notices.push(
        `batch agent definition not installed: ${BATCH_AGENT_DEFINITION_INSTALL_PATH} already exists and was not written by vkb — left untouched. ` +
          'Move or delete it and re-run `vkb update` to install vkb\'s copy.',
      );
    }
  } else if (removeDanglingOwnedFileLink(BATCH_AGENT_DEFINITION_SOURCE, agentDefinitionTarget)) {
    report.applied.push(`batch agent definition unlinked: ${BATCH_AGENT_DEFINITION_INSTALL_PATH} (this vkb no longer bundles one)`);
  }

  const globalSkill = join(homeDirectory, '.claude', 'skills', 'vkb');
  if (isEarlierGlobalSkillInstall(globalSkill)) {
    removeLinkOrDirectory(globalSkill);
    report.applied.push(`removed the global skill install ${homeRelative(homeDirectory, globalSkill)} (the skill is installed per working directory now)`);
  }
  const globalAgentDefinition = join(homeDirectory, '.claude', 'agents', 'vkb-document.md');
  if (isEarlierGlobalAgentDefinitionInstall(globalAgentDefinition)) {
    unlinkSync(globalAgentDefinition);
    report.applied.push(`removed the global batch agent definition ${homeRelative(homeDirectory, globalAgentDefinition)} (installed per working directory now)`);
  }

  return report;
}

/**
 * vkb owned `~/.claude/skills/vkb` and replaced whatever stood there, so any link is ours, a dangling
 * one included. A real directory is ours only when its SKILL.md is the vkb skill — the Windows copy fallback.
 */
function isEarlierGlobalSkillInstall(path: string): boolean {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (!entry) return false;
  if (entry.isSymbolicLink()) return true;
  return entry.isDirectory() && skillManifestNamesVkb(join(path, 'SKILL.md'));
}

function skillManifestNamesVkb(skillManifestPath: string): boolean {
  try {
    return /^---\r?\nname:\s*vkb\s*$/m.test(readFileSync(skillManifestPath, 'utf8'));
  } catch {
    return false;
  }
}

/** `~/.claude/agents/` is shared, so only a file carrying vkb's marker, or a link into a vkb checkout's `skill/agents/`, goes. */
function isEarlierGlobalAgentDefinitionInstall(path: string): boolean {
  const entry = lstatSync(path, { throwIfNoEntry: false });
  if (!entry) return false;
  if (entry.isSymbolicLink() && !existsSync(path)) {
    const recordedTarget = readlinkSync(path);
    return basename(recordedTarget) === 'vkb-document.md' && toPosixPath(dirname(recordedTarget)).endsWith('skill/agents');
  }
  try {
    return readFileSync(path, 'utf8').includes(VKB_OWNED_FILE_MARKER);
  } catch {
    return false;
  }
}

function homeRelative(homeDirectory: string, path: string): string {
  return `~/${toPosixPath(relative(homeDirectory, path))}`;
}
