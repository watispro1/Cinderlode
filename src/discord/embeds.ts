import {
  type APIEmbed,
  type APIEmbedField,
  type APIInteractionResponse,
  InteractionResponseType,
  MessageFlags,
} from 'discord-api-types/v10';

/** Official Cinderlode industrial metalcraft palette (context.md §1.1). */
export const COLORS = {
  obsidian: 1_118_997, // #111315
  copper: 13_139_275, // #C87D4B
  oxblood: 6_165_533, // #5E141D
  offwhite: 15_394_268, // #EAE5DC
} as const;

export interface EmbedReplyOptions {
  readonly ephemeral: boolean;
  readonly color: number;
  readonly title: string;
  readonly description: string;
  readonly fields?: APIEmbedField[];
  readonly thumbnailUrl?: string;
  readonly imageUrl?: string;
  readonly footerText?: string;
}

export function embedReply(opts: EmbedReplyOptions): APIInteractionResponse {
  const embed: APIEmbed = {
    color: opts.color,
    title: opts.title,
    description: opts.description,
    ...(opts.fields && opts.fields.length > 0 ? { fields: opts.fields } : {}),
    ...(opts.thumbnailUrl ? { thumbnail: { url: opts.thumbnailUrl } } : {}),
    ...(opts.imageUrl ? { image: { url: opts.imageUrl } } : {}),
    ...(opts.footerText ? { footer: { text: opts.footerText } } : {}),
  };
  return {
    type: InteractionResponseType.ChannelMessageWithSource,
    data: {
      ...(opts.ephemeral ? { flags: MessageFlags.Ephemeral } : {}),
      embeds: [embed],
    },
  };
}

export function errorReply(title: string, message: string): APIInteractionResponse {
  return embedReply({
    ephemeral: true,
    color: COLORS.oxblood,
    title,
    description: message,
  });
}
