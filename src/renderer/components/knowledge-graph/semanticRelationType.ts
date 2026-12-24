import type { TFunction } from 'i18next';
import type { SemanticRelationEndpoint, SemanticRelationType } from '-/../shared/semantic-relations';

const TYPE_KEYS: Record<SemanticRelationType, string> = {
  related: 'kgRelRelated',
  broader: 'kgRelBroader',
  'part-of': 'kgRelPartOf',
  'depends-on': 'kgRelDependsOn',
  references: 'kgRelReferences',
};

export function semanticRelationTypeLabel(t: TFunction, type: SemanticRelationType): string {
  return t(TYPE_KEYS[type]);
}

export function semanticRelationArrow(type: SemanticRelationType): string {
  return type === 'related' ? '↔' : '→';
}

export function semanticEndpointLabel(endpoint: SemanticRelationEndpoint): string {
  if (endpoint.kind === 'tag') return endpoint.tag;
  const trimmed = endpoint.path.replace(/[\\/]+$/, '');
  return trimmed.split(/[\\/]/).pop() || endpoint.path;
}

export function semanticEndpointKindLabel(t: TFunction, endpoint: SemanticRelationEndpoint): string {
  return t(endpoint.kind === 'tag' ? 'kgRelEndpointTag' : endpoint.kind === 'file' ? 'kgRelEndpointFile' : 'kgRelEndpointDirectory');
}
