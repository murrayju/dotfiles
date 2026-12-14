// Model ids and version ordering for the Concentrate catalog.

// The line is the product name. Version numbers are not part of it, wherever
// they sit: claude-fable-5-2, gpt-6.1-sol, and qwen3.8-max share their line
// with older releases. A date stamp (1017, 0813) is a revision of that line.
export function modelLine(modelId) {
  const words = [];
  for (const part of modelId.split("-")) {
    if (/^\d{4}$/.test(part) || /^\d{8}$/.test(part) || /^\d+(?:\.\d+)+$/.test(part) || /^\d+$/.test(part)) continue;
    // A number after a word of two letters or more is a version: qwen3.8, qwen4.
    // A one-letter prefix stays in the name, so v4 and m3 do not.
    const wordWithVersion = part.match(/^([a-z]{2,})(\d+(?:\.\d+)*)$/i);
    words.push(wordWithVersion ? wordWithVersion[1] : part);
  }
  return words.join("-");
}

export function versionNumbers(modelId) {
  const numbers = [];
  const dates = [];
  for (const part of modelId.split("-")) {
    // A date stamp is a revision and sorts after the real version. Split the
    // month from the day, so 0731 cannot outrank generation 1.
    if (/^\d{4}$/.test(part)) {
      dates.push([Number(part.slice(0, 2)), Number(part.slice(2)), "date"]);
      continue;
    }
    if (/^\d{8}$/.test(part)) {
      dates.push([Number(part.slice(0, 4)), Number(part.slice(4, 6)), Number(part.slice(6)), "date"]);
      continue;
    }
    const dotted = part.match(/^\d+(?:\.\d+)+$/) ?? part.match(/^[a-z]{2,}(\d+(?:\.\d+)*)$/i);
    const value = dotted ? (dotted[1] ?? dotted[0]) : /^\d+$/.test(part) ? part : "";
    if (value) numbers.push(value.split(".").map(Number));
  }
  return [...numbers, ...dates];
}

export function compareNumberLists(leftNumbers, rightNumbers) {
  const count = Math.max(leftNumbers.length, rightNumbers.length);
  for (let index = 0; index < count; index += 1) {
    const leftPart = leftNumbers[index] ?? [];
    const rightPart = rightNumbers[index] ?? [];
    const partCount = Math.max(leftPart.length, rightPart.length);
    for (let partIndex = 0; partIndex < partCount; partIndex += 1) {
      const difference = (rightPart[partIndex] ?? -1) - (leftPart[partIndex] ?? -1);
      if (difference !== 0) return difference;
    }
  }
  return 0;
}

// Higher version first. Compare the version and the date stamp separately, so
// a stamp (0731) cannot outrank a generation (v4-1). The release date breaks a tie.
export function compareModelVersion(left, right) {
  const leftId = typeof left === "string" ? left : left.id;
  const rightId = typeof right === "string" ? right : right.id;
  const leftParts = versionNumbers(leftId);
  const rightParts = versionNumbers(rightId);
  const isDate = (part) => part.at(-1) === "date";
  const versionDifference = compareNumberLists(
    leftParts.filter((part) => !isDate(part)),
    rightParts.filter((part) => !isDate(part)),
  );
  if (versionDifference !== 0) return versionDifference;
  const dateDifference = compareNumberLists(
    leftParts.filter(isDate),
    rightParts.filter(isDate),
  );
  if (dateDifference !== 0) return dateDifference;
  const leftDate = typeof left === "string" ? 0 : (left.release_date ?? 0);
  const rightDate = typeof right === "string" ? 0 : (right.release_date ?? 0);
  return rightDate - leftDate;
}

export function newestModelIdsByLine(models, lines) {
  const newestByLine = new Map();
  for (const model of models) {
    const line = modelLine(model.id);
    if (!lines.includes(line)) continue;
    const current = newestByLine.get(line);
    if (!current || compareModelVersion(current, model) > 0) newestByLine.set(line, model);
  }
  return new Map([...newestByLine].map(([line, model]) => [line, model.id]));
}

export function matchesModelSelection(modelId, selection) {
  if (!/[*?]/.test(selection)) {
    return modelLine(modelId) === selection || modelId === selection;
  }
  const pattern = [...selection]
    .map((char) => {
      if (char === "*") return ".*";
      if (char === "?") return ".";
      return /[\\^$.*+?()[\]{}|]/.test(char) ? `\\${char}` : char;
    })
    .join("");
  return new RegExp(`^${pattern}$`).test(modelId);
}

// Resolve a model line, id, or simple `*`/`?` pattern to the newest release.
export function newestModelForSelection(models, selection) {
  const lineMatches = models.filter((model) => modelLine(model.id) === selection);
  const candidates =
    lineMatches.length > 0
      ? lineMatches
      : models.filter((model) => matchesModelSelection(model.id, selection));
  if (candidates.length === 0) return undefined;
  return candidates.reduce((best, model) => (compareModelVersion(best, model) > 0 ? model : best)).id;
}
