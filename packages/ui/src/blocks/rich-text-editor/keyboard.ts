"use client";

import { closeHistory } from "@tiptap/pm/history";
import { NodeSelection, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";

const moveTopLevelBlock = (view: EditorView, direction: "up" | "down"): boolean => {
  if (!view.editable) {
    return false;
  }
  const { doc, selection } = view.state;
  const isTopNodeSelection = selection instanceof NodeSelection && selection.$from.depth === 0;

  let blockIndex: number;
  let blockPos: number;

  if (isTopNodeSelection) {
    blockIndex = selection.$from.index(0);
    blockPos = selection.from;
  } else {
    if (selection.$from.depth < 1 || selection.$from.index(0) !== selection.$to.index(0)) {
      return false;
    }
    blockIndex = selection.$from.index(0);
    blockPos = selection.$from.before(1);
  }

  const targetIndex = direction === "up" ? blockIndex - 1 : blockIndex + 1;
  if (targetIndex < 0 || targetIndex >= doc.childCount) {
    return false;
  }

  const currentNode = doc.child(blockIndex);
  const adjacentNode = doc.child(targetIndex);
  const { tr } = view.state;

  let delta: number;
  let nextBlockPos: number;

  if (direction === "up") {
    const prevPos = blockPos - adjacentNode.nodeSize;
    tr.replaceWith(prevPos, blockPos + currentNode.nodeSize, [currentNode, adjacentNode]);
    delta = -adjacentNode.nodeSize;
    nextBlockPos = prevPos;
  } else {
    const nextEnd = blockPos + currentNode.nodeSize + adjacentNode.nodeSize;
    tr.replaceWith(blockPos, nextEnd, [adjacentNode, currentNode]);
    delta = adjacentNode.nodeSize;
    nextBlockPos = blockPos + adjacentNode.nodeSize;
  }

  const nextSelection = isTopNodeSelection
    ? NodeSelection.create(tr.doc, nextBlockPos)
    : TextSelection.create(tr.doc, selection.anchor + delta, selection.head + delta);
  closeHistory(tr).setSelection(nextSelection).scrollIntoView();
  view.dispatch(tr);
  return true;
};

const isBlockMoveShortcut = (event: KeyboardEvent) =>
  event.altKey &&
  !event.metaKey &&
  !event.ctrlKey &&
  !event.shiftKey &&
  (event.key === "ArrowUp" || event.key === "ArrowDown");

const isLinkShortcut = (event: KeyboardEvent) =>
  (event.metaKey || event.ctrlKey) &&
  !event.altKey &&
  !event.shiftKey &&
  event.key.toLowerCase() === "k";

export const handleEditorKeyDown = (
  view: EditorView,
  event: KeyboardEvent,
  openLink: () => boolean,
) => {
  if (event.isComposing || view.composing) {
    return false;
  }
  if (
    isBlockMoveShortcut(event) &&
    moveTopLevelBlock(view, event.key === "ArrowUp" ? "up" : "down")
  ) {
    event.preventDefault();
    return true;
  }
  if (isLinkShortcut(event) && openLink()) {
    event.preventDefault();
    return true;
  }
  return false;
};
