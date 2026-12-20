export interface Track {
  /** Первые 12 символов SHA-1 от относительного пути (с прямыми слэшами). */
  id: string;
  /** Путь относительно MUSIC_DIR, с прямыми слэшами. */
  relPath: string;
  title: string;
  artist: string | undefined;
  /** Длительность в секундах, если удалось определить. */
  durationSec: number | undefined;
  /** Строка для поиска: название, исполнитель и имя файла в нижнем регистре. */
  searchKey: string;
}
