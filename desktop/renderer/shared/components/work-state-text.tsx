import { AnimatePresence, motion, useReducedMotion } from 'motion/react';

export function WorkStateText({ value }: { value: string }) {
  const reduce = useReducedMotion();
  return (
    <AnimatePresence initial={false}>
      <motion.span
        key={value}
        style={{ display: 'inline-block' }}
        initial={reduce ? false : { opacity: 0.45, y: 3 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{ duration: reduce ? 0 : 0.16 }}
      >
        {value}
      </motion.span>
    </AnimatePresence>
  );
}
