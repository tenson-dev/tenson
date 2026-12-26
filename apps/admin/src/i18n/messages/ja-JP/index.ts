import shared from "@tenson/shared/i18n/messages/ja-JP";

import account from "./account";
import agent from "./agent";
import auth from "./auth";
import credentials from "./credentials";
import diagnostics from "./diagnostics";
import dictionaryTranslations from "./dictionary-translations";
import exports from "./exports";
import files from "./files";
import knowledgeSettings from "./knowledge-settings";
import metering from "./metering";
import notice from "./notice";
import operations from "./operations";
import preferences from "./preferences";
import queues from "./queues";
import realtime from "./realtime";
import regional from "./regional";
import shell from "./shell";
import showcase from "./showcase";
import system from "./system";
import transfer from "./transfer";
import workbench from "./workbench";

export default {
  ...shared,
  settings: {
    ...shared.settings,
    groups: { ...shared.settings.groups, agentKnowledge: knowledgeSettings.group },
    fields: { ...shared.settings.fields, ...knowledgeSettings.fields },
  },
  account,
  agent,
  credentials,
  auth,
  diagnostics,
  dictionaryTranslations,
  exports,
  files,
  metering,
  notice,
  operations,
  preferences,
  queues,
  realtime,
  regional,
  shell,
  showcase,
  system,
  transfer,
  workbench,
};
