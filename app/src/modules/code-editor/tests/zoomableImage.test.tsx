import { fireEvent, render } from '@testing-library/react';
import { expect, test, vi } from 'vitest';

import ZoomableImage from '@/modules/code-editor/ZoomableImage';

test('zoom in, drag a zoomed image and reset to fit', () => {
  const view = render(<ZoomableImage src="blob:photo" name="plot.jpg" />);
  const image = view.getByRole('img');
  const area = image.parentElement!;
  Object.defineProperties(image, { offsetWidth: { value: 500 }, offsetHeight: { value: 400 } });
  Object.defineProperties(area, { clientWidth: { value: 500 }, clientHeight: { value: 400 } });
  area.setPointerCapture = vi.fn();
  fireEvent.wheel(area, { deltaY: -400, clientX: 0, clientY: 0 });
  expect(image.style.transform).toContain('scale(2.');
  const pointer = (type: string, x: number, y: number) => {
    const event = new MouseEvent(type, { bubbles: true, clientX: x, clientY: y });
    Object.defineProperty(event, 'pointerId', { value: 7 });
    fireEvent(area, event);
  };
  pointer('pointerdown', 10, 10);
  pointer('pointermove', 70, 30);
  expect(area.setPointerCapture).toHaveBeenCalledWith(7);
  expect(image.style.transform).toContain('translate(60px,20px)');
  fireEvent.click(view.getByRole('button'));
  expect(image.style.transform).toBe('translate(0px,0px) scale(1)');
  fireEvent.wheel(area, { deltaY: 400 });
  expect(image.style.transform).toContain('scale(1)');
});
