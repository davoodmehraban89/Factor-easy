// ثبت ایجنت‌های تخصصی — هر ایجنت: run (تولید) + verify (گیت قضاوت)
import {governor} from './governor.mjs';
import {migrationSafety} from './migrationSafety.mjs';
import {postingEngineTests} from './postingEngineTests.mjs';
import {lawHardcodeAudit} from './lawHardcodeAudit.mjs';
import {adrSet} from './adrSet.mjs';
import {packets} from './packets.mjs';
import {report} from './report.mjs';

export const AGENTS = {
  governor,
  migrationSafety,
  postingEngineTests,
  lawHardcodeAudit,
  adrSet,
  packets,
  report,
};
import { audit } from './audit.mjs';
AGENTS.audit = audit;
