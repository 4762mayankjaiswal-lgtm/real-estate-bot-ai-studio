import { supabase } from '../supabaseClient';

export const APP_FILES_BUCKET = 'app-files';
export const APP_VIDEOS_BUCKET = 'app-videos';

const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/gif',
  'image/avif',
]);

const ALLOWED_VIDEO_MIME_TYPES = new Set([
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'video/ogg',
]);

const MAX_IMAGE_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB
const MAX_VIDEO_SIZE_BYTES = 50 * 1024 * 1024; // 50 MB

export function isPrivateStoragePath(value?: string | null): boolean {
  const trimmed = (value || '').trim();
  if (!trimmed) return false;
  if (
    trimmed.startsWith('http://') ||
    trimmed.startsWith('https://') ||
    trimmed.startsWith('data:') ||
    trimmed.startsWith('blob:') ||
    trimmed.startsWith('/')
  ) {
    return false;
  }
  return true;
}

function generateUuid(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(16)}-${Math.random().toString(16).slice(2, 10)}-4000-8000-${Math.random().toString(16).slice(2, 14)}`;
}

function extractSafeExtension(file: File, fallbackExt: string): string {
  const rawName = (file.name || '').trim();
  const dotIdx = rawName.lastIndexOf('.');
  if (dotIdx !== -1 && dotIdx < rawName.length - 1) {
    const ext = rawName
      .slice(dotIdx + 1)
      .toLowerCase()
      .replace(/[^a-z0-9]/g, '');
    if (ext) return ext;
  }
  const mimeSubtype = (file.type || '').split('/')[1] || fallbackExt;
  return mimeSubtype.toLowerCase().replace(/[^a-z0-9]/g, '') || fallbackExt;
}

async function uploadToBucket(params: {
  bucketName: string;
  userId: string;
  featureName: string;
  itemId: string;
  file: File;
  fallbackExt: string;
}): Promise<{ path: string; signedUrl: string }> {
  const { bucketName, userId, featureName, itemId, file, fallbackExt } = params;
  const safeFeature = featureName.replace(/[^a-zA-Z0-9_-]/g, '') || 'files';
  const safeItemId = itemId.replace(/[^a-zA-Z0-9_-]/g, '') || generateUuid();
  const ext = extractSafeExtension(file, fallbackExt);
  const filePath = `${userId}/${safeFeature}/${safeItemId}/${generateUuid()}.${ext}`;

  const { data, error } = await supabase.storage
    .from(bucketName)
    .upload(filePath, file, {
      contentType: file.type,
      upsert: false,
    });

  if (error) {
    throw error;
  }

  const storedPath = data?.path || filePath;
  const signedUrl = await getSignedUrlForBucketFile(bucketName, storedPath);
  return { path: storedPath, signedUrl };
}

export async function uploadFileToAppBucket(params: {
  userId: string;
  featureName: string;
  itemId: string;
  file: File;
}): Promise<{ path: string; signedUrl: string }> {
  const { userId, featureName, itemId, file } = params;

  if (!userId) {
    throw new Error('Sign in with your Supabase Email Account to upload images.');
  }
  if (!ALLOWED_IMAGE_MIME_TYPES.has(file.type)) {
    throw new Error(
      'Unsupported image format. Please select a JPG, PNG, WebP, GIF, or AVIF image.'
    );
  }
  if (file.size > MAX_IMAGE_SIZE_BYTES) {
    throw new Error('Image is larger than 10 MB. Please choose a smaller file.');
  }

  return uploadToBucket({
    bucketName: APP_FILES_BUCKET,
    userId,
    featureName,
    itemId,
    file,
    fallbackExt: 'jpg',
  });
}

export async function uploadVideoToAppBucket(params: {
  userId: string;
  featureName: string;
  itemId: string;
  file: File;
}): Promise<{ path: string; signedUrl: string }> {
  const { userId, featureName, itemId, file } = params;

  if (!userId) {
    throw new Error('Sign in with your Supabase Email Account to upload videos.');
  }
  if (!ALLOWED_VIDEO_MIME_TYPES.has(file.type)) {
    throw new Error(
      'Unsupported video format. Please select an MP4, WebM, MOV, or OGG video.'
    );
  }
  if (file.size > MAX_VIDEO_SIZE_BYTES) {
    throw new Error('Video is larger than 50 MB. Please choose a smaller file.');
  }

  return uploadToBucket({
    bucketName: APP_VIDEOS_BUCKET,
    userId,
    featureName,
    itemId,
    file,
    fallbackExt: 'mp4',
  });
}

export const SHAREABLE_SIGNED_URL_SECONDS = 7 * 24 * 60 * 60; // 7 days

export async function getSignedUrlForBucketFile(
  bucketName: string,
  filePath: string,
  expiresInSeconds = SHAREABLE_SIGNED_URL_SECONDS
): Promise<string> {
  if (!isPrivateStoragePath(filePath)) {
    return filePath;
  }
  const { data, error } = await supabase.storage
    .from(bucketName)
    .createSignedUrl(filePath, expiresInSeconds);
  if (error) throw error;
  return data?.signedUrl || '';
}

export async function getSignedUrlForAppFile(
  filePath: string,
  expiresInSeconds = SHAREABLE_SIGNED_URL_SECONDS
): Promise<string> {
  return getSignedUrlForBucketFile(APP_FILES_BUCKET, filePath, expiresInSeconds);
}

export async function getSignedUrlsForBucket(
  bucketName: string,
  paths: string[],
  expiresInSeconds = SHAREABLE_SIGNED_URL_SECONDS
): Promise<Record<string, string>> {
  const uniquePaths = Array.from(
    new Set(paths.filter((p) => isPrivateStoragePath(p)))
  );
  if (uniquePaths.length === 0) return {};

  const { data, error } = await supabase.storage
    .from(bucketName)
    .createSignedUrls(uniquePaths, expiresInSeconds);

  if (error || !Array.isArray(data)) {
    return {};
  }

  const map: Record<string, string> = {};
  for (const item of data) {
    if (item?.path && item?.signedUrl) {
      map[item.path] = item.signedUrl;
    }
  }
  return map;
}

export async function getSignedUrlsForAppFiles(
  paths: string[],
  expiresInSeconds = SHAREABLE_SIGNED_URL_SECONDS
): Promise<Record<string, string>> {
  return getSignedUrlsForBucket(APP_FILES_BUCKET, paths, expiresInSeconds);
}

export async function getSignedUrlsForAppVideos(
  paths: string[],
  expiresInSeconds = SHAREABLE_SIGNED_URL_SECONDS
): Promise<Record<string, string>> {
  return getSignedUrlsForBucket(APP_VIDEOS_BUCKET, paths, expiresInSeconds);
}

export async function deleteFileFromBucket(
  bucketName: string,
  filePath?: string | null
): Promise<void> {
  if (!isPrivateStoragePath(filePath)) return;
  const { error } = await supabase.storage
    .from(bucketName)
    .remove([filePath as string]);
  if (error) throw error;
}

export async function deleteFileFromAppBucket(
  filePath?: string | null
): Promise<void> {
  return deleteFileFromBucket(APP_FILES_BUCKET, filePath);
}

export async function deleteVideoFromAppBucket(
  filePath?: string | null
): Promise<void> {
  return deleteFileFromBucket(APP_VIDEOS_BUCKET, filePath);
}
