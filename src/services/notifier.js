import { AttachmentBuilder } from 'discord.js';
import { env } from '../config/env.js';
import { downloadItemIconBuffer } from './poeApiClient.js';
import { buildPoeItemEmbed } from '../utils/poeFormatter.js';
import { renderPoeItemCardAttachment } from '../utils/itemCardRenderer.js';

export function formatMentions({ userIds = [], roleIds = [] }) {
  const uniqueUsers = [...new Set(userIds.filter(Boolean))];
  const uniqueRoles = [...new Set(roleIds.filter(Boolean))];

  const parts = [
    ...uniqueRoles.map((id) => `<@&${id}>`),
    ...uniqueUsers.map((id) => `<@${id}>`),
  ];

  return {
    text: parts.join(' '),
    uniqueUsers,
    uniqueRoles,
  };
}

/**
 * Chuẩn bị Embed (đầy đủ chỉ số/mods) + File hình ảnh đẹp (render PoE 2 Item Card PNG hoặc fallback icon gốc)
 * để dùng chung cho cả thông báo tự động, /trade history, /trade selling và /trade item.
 */
export async function buildRichItemMessagePayload(
  itemDoc,
  { heading = null, pageInfo = null, badgeLabel = null } = {}
) {
  let iconData = null;
  if (itemDoc.iconUrl) {
    try {
      iconData = await downloadItemIconBuffer(itemDoc.iconUrl);
    } catch (error) {
      console.warn(`[Media] Không tải được ảnh icon từ CDN (${error.message}).`);
    }
  }

  const files = [];
  let attachedFileName = null;
  let isRenderedCard = false;

  if (env.renderItemCard) {
    try {
      const rendered = await renderPoeItemCardAttachment(itemDoc, {
        iconBuffer: iconData?.buffer || null,
        iconMime: iconData?.contentType || 'image/png',
        badgeLabel,
      });
      files.push(rendered.attachment);
      attachedFileName = rendered.fileName;
      isRenderedCard = true;
    } catch (error) {
      console.warn(
        `[Media] Render card PNG thất bại (${error.message}), chuyển sang đính kèm icon gốc.`
      );
    }
  }

  if (!isRenderedCard && iconData) {
    const safeId = String(itemDoc.itemId || 'item').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 12) || 'item';
    const fileName = `poe2-${safeId}.${iconData.ext}`;
    files.push(new AttachmentBuilder(iconData.buffer, { name: fileName }));
    attachedFileName = fileName;
  }

  const embed = buildPoeItemEmbed(itemDoc, {
    attachedFileName,
    isRenderedCard,
    heading,
    pageInfo,
  });

  return {
    embed,
    files,
    attachedFile: files.length > 0,
    isRenderedCard,
  };
}

/**
 * Gửi thông báo item PoE 2 vừa bán vào kênh Discord, tag user/role và đính kèm thẻ hình ảnh đẹp.
 */
export async function sendSoldItemNotification(
  client,
  { channelId, userIds = [], roleIds = [], itemDoc, heading = '💰 New Item Sold' }
) {
  const channel = await client.channels.fetch(channelId);
  if (!channel || !channel.isTextBased() || typeof channel.send !== 'function') {
    throw new Error(`Không tìm thấy kênh text hợp lệ với ID: ${channelId}`);
  }

  const { text: mentionText, uniqueUsers, uniqueRoles } = formatMentions({ userIds, roleIds });
  const { embed, files, attachedFile, isRenderedCard } = await buildRichItemMessagePayload(
    itemDoc,
    { heading }
  );

  const sentMessage = await channel.send({
    // Tag nằm ở content để Discord ping thực sự người dùng / role
    content: mentionText || undefined,
    embeds: [embed],
    files,
    allowedMentions: {
      parse: [],
      users: uniqueUsers,
      roles: uniqueRoles,
    },
  });

  return {
    messageId: sentMessage.id,
    channelId: channel.id,
    attachedFile,
    isRenderedCard,
  };
}
