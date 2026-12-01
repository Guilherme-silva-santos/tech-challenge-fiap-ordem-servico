const MAX_RECORD_ID = 2_147_483_647;

export function isRecordId(id: number): boolean {
  return Number.isInteger(id) && id > 0 && id <= MAX_RECORD_ID;
}
