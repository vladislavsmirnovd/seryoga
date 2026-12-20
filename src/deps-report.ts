import { generateDependencyReport } from '@discordjs/voice';

// Отчёт о голосовых зависимостях: должны найтись Opus, FFmpeg и DAVE.
console.log(generateDependencyReport());
