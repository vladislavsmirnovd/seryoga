import type { Client } from 'discord.js';
import type { WebConfig } from '../config.js';
import type { Logger } from '../logger.js';
import { isDj } from '../permissions.js';

const API = 'https://discord.com/api/v10';

export interface DiscordUser {
  id: string;
  name: string;
  /** URL аватара на CDN Discord или null. */
  avatar: string | null;
}

/** Вход через Discord (OAuth2, только scope identify): ссылка и обмен кода на пользователя. */
export interface OAuthClient {
  authorizeUrl(state: string): string;
  exchange(code: string): Promise<DiscordUser>;
}

export type AccessResult = { ok: true } | { ok: false; reason: string };

/** Проверка, что пользователь — DJ или администратор на сервере панели. */
export interface AccessChecker {
  check(userId: string): Promise<AccessResult>;
}

export class DiscordOAuth implements OAuthClient {
  constructor(
    private readonly clientId: string,
    private readonly web: WebConfig,
  ) {}

  private get redirectUri(): string {
    return `${this.web.publicUrl}/auth/callback`;
  }

  authorizeUrl(state: string): string {
    const q = new URLSearchParams({
      client_id: this.clientId,
      response_type: 'code',
      scope: 'identify',
      redirect_uri: this.redirectUri,
      state,
      prompt: 'none',
    });
    return `https://discord.com/oauth2/authorize?${q.toString()}`;
  }

  async exchange(code: string): Promise<DiscordUser> {
    const tokenRes = await fetch(`${API}/oauth2/token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: this.clientId,
        client_secret: this.web.clientSecret,
        grant_type: 'authorization_code',
        code,
        redirect_uri: this.redirectUri,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!tokenRes.ok) throw new Error(`Discord OAuth: обмен кода — HTTP ${tokenRes.status}`);
    const token = (await tokenRes.json()) as { access_token?: string };
    if (!token.access_token) throw new Error('Discord OAuth: нет access_token');
    const meRes = await fetch(`${API}/users/@me`, {
      headers: { Authorization: `Bearer ${token.access_token}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!meRes.ok) throw new Error(`Discord OAuth: профиль — HTTP ${meRes.status}`);
    const me = (await meRes.json()) as {
      id: string;
      username: string;
      global_name?: string | null;
      avatar?: string | null;
    };
    // Токен больше не нужен: отзываем, чтобы он нигде не жил.
    void fetch(`${API}/oauth2/token/revoke`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        client_id: this.clientId,
        client_secret: this.web.clientSecret,
        token: token.access_token,
        token_type_hint: 'access_token',
      }),
    }).catch(() => {});
    return {
      id: me.id,
      name: me.global_name || me.username,
      avatar: me.avatar
        ? `https://cdn.discordapp.com/avatars/${me.id}/${me.avatar}.png?size=64`
        : null,
    };
  }
}

const ACCESS_CACHE_MS = 30_000;

/** Права те же, что в Discord: ManageGuild или роль DJ_ROLE_ID. Результат кэшируется на 30 с. */
export class GuildAccessChecker implements AccessChecker {
  private cache = new Map<string, { result: AccessResult; until: number }>();

  constructor(
    private readonly client: Client,
    private readonly guildId: string,
    private readonly djRoleId: string | undefined,
    private readonly log: Logger,
  ) {}

  async check(userId: string): Promise<AccessResult> {
    const cached = this.cache.get(userId);
    if (cached && cached.until > Date.now()) return cached.result;
    const result = await this.lookup(userId);
    if (this.cache.size > 500) this.cache.clear();
    this.cache.set(userId, { result, until: Date.now() + ACCESS_CACHE_MS });
    return result;
  }

  private async lookup(userId: string): Promise<AccessResult> {
    const guild = this.client.guilds.cache.get(this.guildId);
    if (!guild) return { ok: false, reason: 'Бот сейчас не подключён к серверу Discord.' };
    try {
      // force: права могли поменяться, кэш участника не используем.
      const member = await guild.members.fetch({ user: userId, force: true });
      return isDj(member, { djRoleId: this.djRoleId })
        ? { ok: true }
        : { ok: false, reason: 'Панель доступна только DJ и администраторам сервера.' };
    } catch (err) {
      const code = (err as { code?: number }).code;
      if (code === 10007 || code === 10013) {
        return { ok: false, reason: `Вы не участник сервера «${guild.name}».` };
      }
      this.log.warn({ err, userId }, 'Не удалось проверить права в панели');
      return { ok: false, reason: 'Не удалось проверить права. Попробуйте позже.' };
    }
  }
}
