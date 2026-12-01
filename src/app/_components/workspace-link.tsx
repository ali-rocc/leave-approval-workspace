"use client";

import Link from "next/link";
import { useState, type ComponentProps } from "react";

// Dynamic pages need an explicit full prefetch. Start on user intent, not
// every sidebar link at once, so background work does not crowd out clicks.
export function WorkspaceLink(props: ComponentProps<typeof Link>) {
  const [warm, setWarm] = useState(false);
  return (
    <Link
      {...props}
      prefetch={warm}
      onMouseEnter={(event) => {
        setWarm(true);
        props.onMouseEnter?.(event);
      }}
      onFocus={(event) => {
        setWarm(true);
        props.onFocus?.(event);
      }}
      onTouchStart={(event) => {
        setWarm(true);
        props.onTouchStart?.(event);
      }}
    />
  );
}
