import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ConfigError, parseConfig, parseDeployConfig } from '../src/config.js';

const base = {
  DISCORD_TOKEN: 'token-value',
  DISCORD_CLIENT_ID: '123456789012345678',
  MUSIC_DIR: '/srv/music',
};

describe('parseConfig', () => {
  it('применяет значения по умолчанию', () => {
    const c = parseConfig({ ...base });
    expect(c.idleTimeoutSec).toBe(300);
    expect(c.logLevel).toBe('info');
    expect(c.dataDir).toBe(path.resolve('./data'));
    expect(c.guildId).toBeUndefined();
    expect(c.djRoleId).toBeUndefined();
    expect(c.uploadMaxBytes).toBe(50 * 1024 * 1024);
  });

  it('пустые строки из .env считаются незаданными', () => {
    const c = parseConfig({ ...base, GUILD_ID: '', DJ_ROLE_ID: ' ', IDLE_TIMEOUT_SEC: '' });
    expect(c.guildId).toBeUndefined();
    expect(c.djRoleId).toBeUndefined();
    expect(c.idleTimeoutSec).toBe(300);
  });

  it('читает необязательные переменные', () => {
    const c = parseConfig({
      ...base,
      GUILD_ID: '223456789012345678',
      IDLE_TIMEOUT_SEC: '60',
      LOG_LEVEL: 'debug',
    });
    expect(c.guildId).toBe('223456789012345678');
    expect(c.idleTimeoutSec).toBe(60);
    expect(c.logLevel).toBe('debug');
  });

  it('падает с понятной ошибкой без обязательных переменных', () => {
    expect(() => parseConfig({})).toThrow(ConfigError);
    expect(() => parseConfig({})).toThrow(/DISCORD_TOKEN/);
    expect(() => parseConfig({ ...base, MUSIC_DIR: '' })).toThrow(/MUSIC_DIR/);
  });

  it('отклоняет неверный ID приложения', () => {
    expect(() => parseConfig({ ...base, DISCORD_CLIENT_ID: 'abc' })).toThrow(/DISCORD_CLIENT_ID/);
  });

  it('не включает токен в текст ошибки', () => {
    try {
      parseConfig({ ...base, DISCORD_CLIENT_ID: 'bad' });
    } catch (err) {
      expect(String(err)).not.toContain('token-value');
    }
  });
});

describe('parseDeployConfig', () => {
  it('не требует MUSIC_DIR', () => {
    const c = parseDeployConfig({ DISCORD_TOKEN: 't', DISCORD_CLIENT_ID: base.DISCORD_CLIENT_ID });
    expect(c.clientId).toBe(base.DISCORD_CLIENT_ID);
  });
});

describe('веб-панель в конфигурации', () => {
  const webEnv = {
    ...base,
    GUILD_ID: '384736827354906625',
    WEB_PUBLIC_URL: 'https://seryoga.duckdns.org/',
    DISCORD_CLIENT_SECRET: 'secret-value',
  };

  it('выключена, если не заданы адрес и секрет', () => {
    expect(parseConfig({ ...base }).web).toBeUndefined();
  });

  it('включается с адресом, секретом и сервером; слэш в конце убирается', () => {
    expect(parseConfig(webEnv).web).toEqual({
      publicUrl: 'https://seryoga.duckdns.org',
      port: 8080,
      host: '127.0.0.1',
      clientSecret: 'secret-value',
      guildId: '384736827354906625',
    });
  });

  it('без секрета или сервера — понятная ошибка, секрет в текст не попадает', () => {
    expect(() => parseConfig({ ...webEnv, DISCORD_CLIENT_SECRET: '' })).toThrow(
      /DISCORD_CLIENT_SECRET/,
    );
    expect(() => parseConfig({ ...webEnv, GUILD_ID: '' })).toThrow(/WEB_GUILD_ID/);
    try {
      parseConfig({ ...webEnv, WEB_PUBLIC_URL: 'ftp://x' });
    } catch (err) {
      expect((err as Error).message).not.toContain('secret-value');
    }
  });

  it('WEB_GUILD_ID важнее GUILD_ID', () => {
    expect(parseConfig({ ...webEnv, WEB_GUILD_ID: '111111111111111111' }).web?.guildId).toBe(
      '111111111111111111',
    );
  });
});
