import { describe, expect, it } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { App } from '../src/App';

describe('App shell', () => {
  it('shows Google authentication first and navigates between Library and Settings once unlocked', () => {
    render(<App />);
    expect(screen.getByText('Folium')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Sign in to Folium' })).toBeInTheDocument();

    fireEvent.click(
      screen.getByRole('button', { name: 'Continue in Local-Only Mode (No Cloud Sync)' }),
    );
    expect(screen.getByRole('heading', { name: 'Library' })).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
    expect(screen.getByRole('heading', { name: 'Settings' })).toBeInTheDocument();
  });
});
