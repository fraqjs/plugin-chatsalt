import { type Context, msg, param } from '@fraqjs/fraq';
import type { ai } from '@fraqjs/plugin-ai';

import type { ResolvedConfig } from './config';
import type { WebSearchRuntime } from './tool';
import { stringifyModel } from './utils';

export interface CommandDeps {
  version: string;
  config: ResolvedConfig;
  chatModel: ai.LanguageModel;
  visionModel?: ai.LanguageModel;
  webSearch: WebSearchRuntime;
}

export function registerCommands(ctx: Context, deps: CommandDeps): void {
  const { version, config, chatModel, visionModel, webSearch } = deps;
  const chatsalt = ctx.router.group('chatsalt');

  chatsalt.command('inspect').execute(async (session) => {
    const information: string[] = [
      '===== Chatsalt 信息 =====',
      `版本: ${version}`,
      `对话模型: ${stringifyModel(chatModel)}`,
    ];
    if (config.reasoning) {
      information.push(`推理等级: ${config.reasoning}`);
    }
    if (visionModel) {
      information.push(`视觉模型: ${stringifyModel(visionModel)}`);
    }
    if (webSearch.mode === 'external') {
      information.push(`网页搜索模型: ${stringifyModel(webSearch.model)}`);
    }
    if (webSearch.mode === 'deepseek') {
      information.push('网页搜索: DeepSeek Search API');
    }
    await session.reply(msg`${information.join('\n')}`);
  });

  chatsalt
    .filter((session) => session.raw.message_scene === 'group' && config.owners.includes(session.raw.sender_id))
    .command('rename')
    .arg('newName', param.greedy())
    .execute(async (session, { newName }) => {
      await ctx.client.set_group_member_card({
        group_id: session.raw.peer_id,
        user_id: session.selfId,
        card: newName,
      });
      await session.reply(msg`已将机器人昵称修改为 ${newName}`);
    });
}
