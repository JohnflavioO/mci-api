import type { ReactNode } from "react";

/**
 * Faixa de avisos rolando na horizontal. O conteúdo aparece duas vezes para o loop não ter
 * emenda; a segunda cópia fica oculta para leitores de tela. Sem animação para quem pede
 * movimento reduzido.
 */
export function Marquee({ items, className = "", itemClassName = "", separator, duration = 38, label }: {
  items: ReactNode[];
  className?: string;
  itemClassName?: string;
  separator?: ReactNode;
  duration?: number;
  label: string;
}) {
  const row = (hidden: boolean) => (
    <ul className="flex shrink-0 items-center" aria-hidden={hidden || undefined}>
      {/* Repete os itens para preencher telas largas antes do loop. */}
      {[...items, ...items].map((item, index) => (
        <li key={index} className={`flex shrink-0 items-center whitespace-nowrap ${itemClassName}`}>
          {item}
          {separator}
        </li>
      ))}
    </ul>
  );
  return (
    <div className={`sh-marquee overflow-hidden ${className}`} role="region" aria-label={label} style={{ ["--sh-marquee-duration" as string]: `${duration}s` }}>
      <div className="sh-marquee__track">
        {row(false)}
        {row(true)}
      </div>
    </div>
  );
}
