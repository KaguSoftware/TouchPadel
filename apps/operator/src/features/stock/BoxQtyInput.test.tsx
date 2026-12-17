import { describe, it, expect } from 'vitest';
import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { LocaleProvider } from '../../lib/i18n';
import { BoxQtyInput, useStockFormat } from './stockUi';

// Eggs, 30 to a box (Majed 2026-12-17): typed as boxes + loose, kept as pieces.
function Harness({ start = '' }: { start?: string }) {
  const [v, setV] = useState(start);
  return (
    <>
      <BoxQtyInput value={v} size={30} label="Eggs" onChange={setV} />
      <output data-testid="pieces">{v}</output>
      <button type="button">elsewhere</button>
    </>
  );
}

function Shown({ n }: { n: number }) {
  const fmt = useStockFormat();
  return <span data-testid="shown">{fmt.boxes(n, 30, 'pc')}</span>;
}

const wrap = (ui: React.ReactNode) => render(<LocaleProvider>{ui}</LocaleProvider>);

describe('BoxQtyInput', () => {
  it('10 boxes and 6 loose are 306 pieces', async () => {
    const user = userEvent.setup();
    wrap(<Harness />);
    await user.type(screen.getByLabelText('Eggs: Boxes'), '10');
    await user.type(screen.getByLabelText('Eggs: Loose'), '6');
    expect(screen.getByTestId('pieces').textContent).toBe('306');
  });

  it('a full box of loose pieces folds into the boxes on leaving', async () => {
    const user = userEvent.setup();
    wrap(<Harness start="300" />);
    expect((screen.getByLabelText('Eggs: Boxes') as HTMLInputElement).value).toBe('10');
    await user.type(screen.getByLabelText('Eggs: Loose'), '35');
    expect(screen.getByTestId('pieces').textContent).toBe('335');
    await user.click(screen.getByRole('button', { name: 'elsewhere' }));
    expect((screen.getByLabelText('Eggs: Boxes') as HTMLInputElement).value).toBe('11');
    expect((screen.getByLabelText('Eggs: Loose') as HTMLInputElement).value).toBe('5');
  });

  it('shows stock as boxes plus loose', () => {
    wrap(<><Shown n={306} /></>);
    expect(screen.getByTestId('shown').textContent).toBe('10 boxes + 6 pcs');
  });
});
