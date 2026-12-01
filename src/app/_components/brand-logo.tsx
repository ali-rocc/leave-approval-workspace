import Image from "next/image";

export function BrandLogo({ className = "" }: { className?: string }) {
  return (
    <Image
      alt=""
      className={`brand-logo${className ? ` ${className}` : ""}`}
      height={512}
      sizes="48px"
      src="/brand/calendar-mark.svg"
      width={512}
    />
  );
}
