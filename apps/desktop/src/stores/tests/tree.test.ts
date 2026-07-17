import { describe, expect, it } from 'vitest';
import {
  childrenOf,
  findLeafById,
  findNode,
  movesRemapper,
  pathRemapper,
  remapPaths,
  targetPaths,
} from '../tree';

const tree = [
  {
    kind: 'folder',
    id: '/ws/requests/Group',
    name: 'Group',
    path: '/ws/requests/Group',
    children: [
      { kind: 'request', id: 'r1', name: 'Ping', path: '/ws/requests/Group/Ping.relay.yaml' },
    ],
  },
  { kind: 'request', id: 'r2', name: 'Zen', path: '/ws/requests/Zen.relay.yaml' },
];

describe('findNode / findLeafById', () => {
  it('finds nested nodes by path', () => {
    expect(findNode(tree, '/ws/requests/Group/Ping.relay.yaml')?.name).toBe('Ping');
    expect(findNode(tree, '/ws/requests/Missing')).toBeNull();
  });

  it('finds leaves by id, never folders', () => {
    expect(findLeafById(tree, 'r1')?.path).toBe('/ws/requests/Group/Ping.relay.yaml');
    // A folder's id is its path — it must not match as a document.
    expect(findLeafById(tree, '/ws/requests/Group')).toBeNull();
  });
});

describe('childrenOf', () => {
  it('returns the tree itself at the root, a folder’s children below', () => {
    expect(childrenOf(tree, '/ws/requests', '/ws/requests')).toHaveLength(2);
    expect(childrenOf(tree, '/ws/requests/Group', '/ws/requests')).toHaveLength(1);
    expect(childrenOf(tree, '/ws/requests/Zen.relay.yaml', '/ws/requests')).toHaveLength(0);
  });
});

describe('remappers', () => {
  it('pathRemapper covers the node and its subtree', () => {
    const remap = pathRemapper('/a/b', '/a/c');
    expect(remap('/a/b')).toBe('/a/c');
    expect(remap('/a/b/x.yaml')).toBe('/a/c/x.yaml');
    expect(remap('/a/bb')).toBe('/a/bb');
    expect(remap(null)).toBeNull();
  });

  it('movesRemapper applies the first matching pair', () => {
    const remap = movesRemapper([
      { from: '/a/one', to: '/z/one' },
      { from: '/a/two', to: '/z/two' },
    ]);
    expect(remap('/a/two/in.yaml')).toBe('/z/two/in.yaml');
    expect(remap('/a/other')).toBe('/a/other');
  });

  it('remapPaths rewrites every held path field', () => {
    const next = remapPaths(
      {
        selectedPaths: ['/a/b/x'],
        anchorPath: '/a/b',
        openPath: '/a/b/x',
        expanded: { '/a/b': true, '/keep': false },
      },
      pathRemapper('/a/b', '/a/c'),
    );
    expect(next.selectedPaths).toEqual(['/a/c/x']);
    expect(next.anchorPath).toBe('/a/c');
    expect(next.openPath).toBe('/a/c/x');
    expect(next.expanded).toEqual({ '/a/c': true, '/keep': false });
  });
});

describe('targetPaths', () => {
  it('drops paths already covered by a selected ancestor', () => {
    expect(targetPaths(['/a/b', '/a/b/child', '/a/z'])).toEqual(['/a/b', '/a/z']);
    expect(targetPaths('/solo')).toEqual(['/solo']);
  });
});
