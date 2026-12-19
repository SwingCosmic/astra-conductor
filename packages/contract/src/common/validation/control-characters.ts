/** C0 范围为 U+0000 到 U+001F，不包含 DEL。 */
export function hasC0Control(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    if (value.charCodeAt(index) < 0x20) return true;
  }
  return false;
}

export function hasAsciiControl(value: string): boolean {
  return hasC0Control(value) || value.includes("\x7f");
}
