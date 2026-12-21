import { describe, expect, it } from 'vitest';
import { Queue } from '../src/player/queue.js';

const q = (tracks: string[], current = 0, repeat: 'off' | 'track' | 'queue' = 'off') =>
  new Queue({ tracks, current, repeat });

describe('Правило 1: трек доиграл', () => {
  it('repeat=off: следующий трек', () => {
    const queue = q(['a', 'b', 'c']);
    expect(queue.onTrackEnd()).toBe(1);
    expect(queue.currentId).toBe('b');
  });

  it('repeat=track: тот же трек', () => {
    const queue = q(['a', 'b'], 0, 'track');
    expect(queue.onTrackEnd()).toBe(0);
    expect(queue.currentId).toBe('a');
  });

  it('конец списка, repeat=off: остановка, треки остаются', () => {
    const queue = q(['a', 'b'], 1);
    expect(queue.onTrackEnd()).toBe(-1);
    expect(queue.current).toBe(-1);
    expect(queue.length).toBe(2);
  });

  it('конец списка, repeat=queue: с начала', () => {
    const queue = q(['a', 'b'], 1, 'queue');
    expect(queue.onTrackEnd()).toBe(0);
  });

  it('конец списка, repeat=track: тот же трек', () => {
    const queue = q(['a', 'b'], 1, 'track');
    expect(queue.onTrackEnd()).toBe(1);
  });

  it('один трек, repeat=queue: снова он же', () => {
    expect(q(['a'], 0, 'queue').onTrackEnd()).toBe(0);
  });

  it('пустая очередь: ничего', () => {
    const queue = new Queue();
    expect(queue.onTrackEnd()).toBe(-1);
    expect(queue.currentId).toBeUndefined();
  });
});

describe('Правило 2: «Следующий» вручную', () => {
  it('идёт вперёд даже при repeat=track', () => {
    const queue = q(['a', 'b'], 0, 'track');
    expect(queue.next()).toBe(1);
  });

  it('на последнем: repeat=off → остановка', () => {
    expect(q(['a', 'b'], 1).next()).toBe(-1);
  });

  it('на последнем: repeat=track → остановка (правило конца списка)', () => {
    expect(q(['a', 'b'], 1, 'track').next()).toBe(-1);
  });

  it('на последнем: repeat=queue → с начала', () => {
    expect(q(['a', 'b'], 1, 'queue').next()).toBe(0);
  });

  it('пустая очередь и ничего не играет', () => {
    expect(new Queue().next()).toBe(-1);
  });
});

describe('Правило 3: «Предыдущий»', () => {
  it('прошло больше 5 с: текущий сначала', () => {
    const queue = q(['a', 'b'], 1);
    expect(queue.previous(5001)).toEqual({ action: 'restart', index: 1 });
    expect(queue.current).toBe(1);
  });

  it('прошло ровно 5 с или меньше: предыдущий трек', () => {
    const queue = q(['a', 'b'], 1);
    expect(queue.previous(5000)).toEqual({ action: 'play', index: 0 });
    expect(queue.currentId).toBe('a');
  });

  it('первый трек, repeat=queue: последний', () => {
    const queue = q(['a', 'b', 'c'], 0, 'queue');
    expect(queue.previous(1000)).toEqual({ action: 'play', index: 2 });
  });

  it('первый трек, repeat=off/track: текущий сначала', () => {
    expect(q(['a', 'b'], 0).previous(0)).toEqual({ action: 'restart', index: 0 });
    expect(q(['a', 'b'], 0, 'track').previous(0)).toEqual({ action: 'restart', index: 0 });
  });

  it('один трек, repeat=queue: текущий сначала', () => {
    expect(q(['a'], 0, 'queue').previous(0)).toEqual({ action: 'restart', index: 0 });
  });

  it('очередь закончилась: последний трек', () => {
    const queue = q(['a', 'b'], -1);
    expect(queue.previous(0)).toEqual({ action: 'play', index: 1 });
  });

  it('пустая очередь: ничего', () => {
    expect(new Queue().previous(0)).toEqual({ action: 'none' });
  });
});

describe('Правило 4: «Перемешать»', () => {
  it('не трогает текущий и пройденные', () => {
    const tracks = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    const queue = q(tracks, 2);
    let seed = 7;
    queue.shuffle(() => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646);
    expect(queue.tracks.slice(0, 3)).toEqual(['a', 'b', 'c']);
    expect(queue.current).toBe(2);
    expect([...queue.tracks].sort()).toEqual(tracks);
  });

  it('меняет порядок оставшихся', () => {
    const queue = q(['a', 'b', 'c', 'd'], 0);
    queue.shuffle(() => 0); // j всегда = начало диапазона
    expect(queue.tracks).toEqual(['a', 'c', 'd', 'b']);
  });

  it('пустая очередь и один трек не ломаются', () => {
    const empty = new Queue();
    empty.shuffle();
    expect(empty.tracks).toEqual([]);
    const one = q(['a'], 0);
    one.shuffle();
    expect(one.tracks).toEqual(['a']);
  });

  it('не режим: repeat не меняется', () => {
    const queue = q(['a', 'b', 'c'], 0, 'queue');
    queue.shuffle();
    expect(queue.repeat).toBe('queue');
  });
});

describe('Правило 5: move, remove, «Играть следующим»', () => {
  it('move текущего трека переносит current', () => {
    const queue = q(['a', 'b', 'c', 'd'], 1);
    queue.move(1, 3);
    expect(queue.tracks).toEqual(['a', 'c', 'd', 'b']);
    expect(queue.currentId).toBe('b');
  });

  it('move из-за текущего вперёд него сдвигает current вперёд', () => {
    const queue = q(['a', 'b', 'c', 'd'], 1);
    queue.move(3, 0);
    expect(queue.tracks).toEqual(['d', 'a', 'b', 'c']);
    expect(queue.currentId).toBe('b');
  });

  it('move из-перед текущего за него сдвигает current назад', () => {
    const queue = q(['a', 'b', 'c', 'd'], 2);
    queue.move(0, 3);
    expect(queue.tracks).toEqual(['b', 'c', 'd', 'a']);
    expect(queue.currentId).toBe('c');
  });

  it('move на позицию текущего снизу', () => {
    const queue = q(['a', 'b', 'c', 'd'], 1);
    queue.move(0, 1);
    expect(queue.tracks).toEqual(['b', 'a', 'c', 'd']);
    expect(queue.currentId).toBe('b');
  });

  it('move с неверными индексами ничего не делает', () => {
    const queue = q(['a', 'b'], 0);
    expect(queue.move(0, 5)).toBe(false);
    expect(queue.move(-1, 0)).toBe(false);
    expect(queue.tracks).toEqual(['a', 'b']);
  });

  it('remove перед текущим сдвигает current', () => {
    const queue = q(['a', 'b', 'c'], 2);
    expect(queue.remove(0)).toEqual({ removed: true, currentRemoved: false });
    expect(queue.currentId).toBe('c');
    expect(queue.current).toBe(1);
  });

  it('remove после текущего не трогает current', () => {
    const queue = q(['a', 'b', 'c'], 0);
    queue.remove(2);
    expect(queue.currentId).toBe('a');
  });

  it('remove текущего = переход к следующему', () => {
    const queue = q(['a', 'b', 'c'], 1);
    expect(queue.remove(1)).toEqual({ removed: true, currentRemoved: true });
    expect(queue.currentId).toBe('c');
  });

  it('remove текущего последнего: repeat=off → остановка, repeat=queue → с начала', () => {
    const off = q(['a', 'b'], 1);
    off.remove(1);
    expect(off.current).toBe(-1);
    const loop = q(['a', 'b'], 1, 'queue');
    loop.remove(1);
    expect(loop.currentId).toBe('a');
  });

  it('remove единственного трека', () => {
    const queue = q(['a'], 0, 'queue');
    queue.remove(0);
    expect(queue.current).toBe(-1);
    expect(queue.length).toBe(0);
  });

  it('insertNext ставит сразу после текущего', () => {
    const queue = q(['a', 'b', 'c'], 0);
    expect(queue.insertNext('x')).toBe(1);
    expect(queue.tracks).toEqual(['a', 'x', 'b', 'c']);
    expect(queue.currentId).toBe('a');
    expect(queue.next()).toBe(1);
    expect(queue.currentId).toBe('x');
  });

  it('moveToNext: трек после текущего переезжает сразу за него', () => {
    const queue = q(['a', 'b', 'c', 'd'], 1);
    expect(queue.moveToNext(3)).toBe(2);
    expect(queue.tracks).toEqual(['a', 'b', 'd', 'c']);
    expect(queue.currentId).toBe('b');
  });

  it('moveToNext: пройденный трек переезжает за текущий, current сдвигается', () => {
    const queue = q(['a', 'b', 'c', 'd'], 2);
    expect(queue.moveToNext(0)).toBe(2);
    expect(queue.tracks).toEqual(['b', 'c', 'a', 'd']);
    expect(queue.currentId).toBe('c');
    expect(queue.next()).toBe(2);
    expect(queue.currentId).toBe('a');
  });

  it('moveToNext: текущий трек и неверный индекс — ничего', () => {
    const queue = q(['a', 'b'], 0);
    expect(queue.moveToNext(0)).toBe(-1);
    expect(queue.moveToNext(5)).toBe(-1);
    expect(q(['a', 'b'], -1).moveToNext(1)).toBe(-1);
  });

  it('insertNext, когда ничего не играет: в конец', () => {
    const queue = q(['a'], -1);
    expect(queue.insertNext('x')).toBe(1);
  });
});

describe('Правило 6: стоп и очистка', () => {
  it('clear: очередь пуста, current = −1', () => {
    const queue = q(['a', 'b'], 1, 'queue');
    queue.clear();
    expect(queue.snapshot()).toEqual({ tracks: [], current: -1, repeat: 'queue' });
  });

  it('clearExceptCurrent оставляет только текущий', () => {
    const queue = q(['a', 'b', 'c'], 1);
    queue.clearExceptCurrent();
    expect(queue.tracks).toEqual(['b']);
    expect(queue.current).toBe(0);
  });

  it('clearExceptCurrent без текущего очищает всё', () => {
    const queue = q(['a', 'b'], -1);
    queue.clearExceptCurrent();
    expect(queue.tracks).toEqual([]);
  });
});

describe('Прочее', () => {
  it('add возвращает индекс первого добавленного', () => {
    const queue = q(['a'], 0);
    expect(queue.add(['b', 'c'])).toBe(1);
    expect(queue.upcoming()).toEqual(['b', 'c']);
  });

  it('upcoming с лимитом', () => {
    expect(q(['a', 'b', 'c', 'd'], 0).upcoming(2)).toEqual(['b', 'c']);
  });

  it('replace делает текущим первый трек', () => {
    const queue = q(['a'], 0);
    queue.replace(['x', 'y']);
    expect(queue.currentId).toBe('x');
    queue.replace([]);
    expect(queue.current).toBe(-1);
  });

  it('removeIds удаляет все вхождения и сообщает об удалении текущего', () => {
    const queue = q(['a', 'b', 'a', 'c'], 1);
    expect(queue.removeIds(new Set(['a']))).toEqual({ currentRemoved: false });
    expect(queue.tracks).toEqual(['b', 'c']);
    expect(queue.currentId).toBe('b');
    expect(queue.removeIds(new Set(['b'])).currentRemoved).toBe(true);
    expect(queue.currentId).toBe('c');
  });

  it('renameId заменяет ID во всех вхождениях, позиции и текущий трек не меняются', () => {
    const queue = q(['a', 'b', 'a'], 2);
    queue.renameId('a', 'z');
    expect(queue.tracks).toEqual(['z', 'b', 'z']);
    expect(queue.current).toBe(2);
    expect(queue.currentId).toBe('z');
  });

  it('jumpTo', () => {
    const queue = q(['a', 'b'], 0);
    expect(queue.jumpTo(1)).toBe(true);
    expect(queue.jumpTo(9)).toBe(false);
    expect(queue.currentId).toBe('b');
  });
});
