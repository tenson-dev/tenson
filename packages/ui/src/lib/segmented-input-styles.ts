export function getSegmentClassName(editable: boolean) {
  return editable
    ? [
        "box-content rounded-xs bg-transparent px-0.5 text-center tabular-nums outline-none",
        "transition-colors duration-100 motion-reduce:transition-none",
        "focus:bg-accent focus:text-accent-foreground",
        "data-empty:text-muted-foreground",
        "data-[type=year]:w-[4.5ch]",
        "data-[type=month]:w-[2.5ch] data-[type=day]:w-[2.5ch]",
        "data-[type=hour]:w-[2.5ch] data-[type=minute]:w-[2.5ch] data-[type=second]:w-[2.5ch]",
        "data-[type=dayPeriod]:w-[3.5ch]",
      ].join(" ")
    : "px-0.5 text-muted-foreground select-none";
}
