import type { AudiobookManifest, AudiobookListeningHistoryEventType } from "./audiobook";
import type { BookCard } from "./book";

/** Local download lifecycle for an audiobook on this device. */
export const OFFLINE_AUDIOBOOK_STATUSES = ["pending", "downloading", "ready", "error", "cancelled"] as const;
export type OfflineAudiobookStatus = (typeof OFFLINE_AUDIOBOOK_STATUSES)[number];

/**
 * Finer-grained UI phase for in-progress offline saves.
 * Older IndexedDB rows may omit this field; treat missing as derived from `status`.
 */
export const OFFLINE_DOWNLOAD_PHASES = ["queued", "downloading", "paused", "waiting", "failed"] as const;
export type OfflineDownloadPhase = (typeof OFFLINE_DOWNLOAD_PHASES)[number];

export type AudiobookPlaybackSource = "offline" | "streaming";

/**
 * Per-device metadata for a saved-offline audiobook. Complete audio blobs live in Cache Storage;
 * in-progress byte chunks live in IndexedDB; this record (and sync queues) live in IndexedDB.
 */
export interface OfflineAudiobookRecord {
  bookId: number;
  userId: number;
  libraryId: number;
  /** Snapshot at save time so the dashboard can hide private-library titles without a network round-trip. */
  passwordProtected: boolean;
  title: string;
  authors: string[];
  narrators: string[];
  hasCover: boolean;
  coverVersion?: string;
  manifest: AudiobookManifest;
  /** Minimal card snapshot for the Downloaded Audiobooks shelf. */
  card: BookCard;
  status: OfflineAudiobookStatus;
  /** Optional UI phase for active/interrupted downloads. */
  downloadPhase?: OfflineDownloadPhase | null;
  /** 0–100 download progress. */
  progress: number;
  bytesTotal: number;
  bytesDownloaded: number;
  /**
   * Durable per-asset byte offsets for mid-file resume (completed Cache parts are omitted).
   * Keys are assetId. Optional for records saved before byte-level resume.
   */
  partialOffsets?: Record<string, number>;
  errorMessage?: string | null;
  savedAt: string;
  updatedAt: string;
}

export interface OfflineAudiobookStorageSummary {
  bookCount: number;
  bytesUsed: number;
}

export interface OfflinePlaybackProgressItem {
  id: string;
  bookId: number;
  userId: number;
  assetId: string;
  positionMs: number;
  capturedAt: string;
  operationId: string;
  baseRevision: number;
  manifestRevision: string;
  createdAt: string;
  attempts: number;
}

export interface OfflineListeningHistoryItem {
  id: string;
  bookId: number;
  userId: number;
  assetId: string;
  positionMs: number;
  absolutePositionMs: number;
  percentage: number;
  chapterTitle: string | null;
  eventType: AudiobookListeningHistoryEventType;
  createdAt: string;
  attempts: number;
}
