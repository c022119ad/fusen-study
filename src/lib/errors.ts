export class AppError extends Error {}
export class UnauthorizedError extends AppError {
  constructor() {
    super("ログインが必要です");
  }
}
export class ForbiddenError extends AppError {
  constructor() {
    super("この操作をする権限がありません");
  }
}
export class NotFoundError extends AppError {
  constructor(what = "対象") {
    super(`${what}が見つかりません`);
  }
}
export class ConflictError extends AppError {
  constructor(public latestVersion: number) {
    super(`ほかの人が先に保存しました（最新は版${latestVersion}）。読み込み直してからやり直してください`);
  }
}
export class ValidationError extends AppError {}

/** 画面用: 権限がない・存在しないときは 404 として扱う（存在を推測させない） */
export async function orNotFound<T>(p: Promise<T>): Promise<T> {
  const { notFound } = await import("next/navigation");
  try {
    return await p;
  } catch (e) {
    if (e instanceof ForbiddenError || e instanceof NotFoundError) notFound();
    throw e;
  }
}
