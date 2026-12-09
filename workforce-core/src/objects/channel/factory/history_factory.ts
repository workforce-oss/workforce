import { CredentialHelper } from "../../credential/helper.js";
import { DiscordChannelHistory } from "../impl/discord/discord_channel_history.js";
import { SlackChannelHistory } from "../impl/slack/slack_channel_history.js";
import { ChannelConfig, ChannelHistory, ChannelType } from "../model.js";

export class ChannelHistoryFactory {
    private static readonly historyTypes: ChannelType[] = ["slack-channel", "discord-channel"];

    static supports(type: ChannelType): boolean {
        return this.historyTypes.includes(type);
    }

    static async create(config: ChannelConfig): Promise<ChannelHistory> {
        const merged = await CredentialHelper.instance.mergeCredential(config, "channel");
        switch (config.type) {
            case "slack-channel":
                return new SlackChannelHistory(merged);
            case "discord-channel":
                return new DiscordChannelHistory(merged);
            default:
                throw new Error(`ChannelHistoryFactory.create() channel type ${config.type} has no provider history`);
        }
    }
}
