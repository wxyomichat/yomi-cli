import type { Gateway } from '../core/api.js';
import { tr } from '../core/i18n.js';
import { encodeBody, type Json, idOf, RawBody } from '../core/json.js';
import { type LocalState, sha256 } from '../core/state.js';
import { markVideosBound } from '../gen/ugcVideo.js';
import { call, UgcFailure, wireIds } from './api.js';
import { contentForSubmission, type ResolvedCharacter } from './character.js';

/**
 * `npc/create_ugc_character` as the app submits: the whole request frozen with its
 * `client_request_id` before it goes; an unknown answer (network) is retried with the same frozen
 * request, even if the file changed since; a clear refusal (400 / 403 / 409 / 422 / 42201 / 50301)
 * frees it.
 * Create makes a Pending review version at once (no separate submit). The server runs the text
 * review synchronously: 42201 refused, 50301 unavailable.
 */

export const ReviewState: Record<number, string> = {
  get 1() {
    return tr('审核中', 'in review', 'en revisión', 'em revisão');
  },
  get 2() {
    return tr('已通过', 'approved', 'aprobado', 'aprovado');
  },
  get 3() {
    return tr('未通过', 'not approved', 'no aprobado', 'não aprovado');
  },
};

export type CreateOutcome = {
  npcId: string;
  version: string;
  reviewState: number;
  reasonCode: string;
  /** The earlier unconfirmed request was sent again instead of the current file. */
  recovered: boolean;
};

export class AlreadyCreated extends Error {
  constructor(public readonly npcId: string) {
    super(
      tr(
        `这个文件的当前内容已经创建过角色 ${npcId}`,
        `A character was already created from this file's current content: ${npcId}`,
        `Ya se creó un personaje con el contenido actual de este archivo: ${npcId}`,
        `Um personagem já foi criado com o conteúdo atual deste arquivo: ${npcId}`,
      ),
    );
    this.name = 'AlreadyCreated';
  }
}

const REFUSED = new Set(['400', '403', '409', '422', '42201', '50301', '1505011041', '1505011051']);

export function failureMessage(code: string, recovering: boolean): string {
  if (code === '42201')
    return recovering
      ? tr(
          '之前未确认的提交被文本审核拒绝；文件内容未改动，请修改后重新提交',
          "The earlier unconfirmed submission was rejected by text review; your file wasn't changed. Edit it and submit again",
          'La revisión de texto rechazó el envío anterior sin confirmar; tu archivo no se modificó. Edítalo y vuelve a enviarlo',
          'A revisão de texto rejeitou o envio anterior não confirmado; seu arquivo não foi alterado. Edite-o e envie novamente',
        )
      : tr(
          '角色文本没有通过审核，请修改后重试',
          "The character's text didn't pass review; edit it and try again",
          'El texto del personaje no pasó la revisión; edítalo e inténtalo de nuevo',
          'O texto do personagem não passou na revisão; edite-o e tente novamente',
        );
  if (code === '50301')
    return tr(
      '文本审核暂时不可用，请稍后重试',
      'Text review is unavailable right now; try again later',
      'La revisión de texto no está disponible en este momento; inténtalo más tarde',
      'A revisão de texto está indisponível no momento; tente novamente mais tarde',
    );
  if (code === '409')
    return tr(
      '角色已被修改，请重新读取后再提交',
      'The character has changed; reload it and submit again',
      'El personaje cambió; vuelve a cargarlo y envíalo de nuevo',
      'O personagem foi alterado; recarregue-o e envie novamente',
    );
  if (code === '1505011041')
    return tr(
      '绑定的世界观现在不能用：它可能还没发布、是私密的（公开角色只能绑定公开世界观）、已删除或已下架',
      "The bound World can't be used now: it may be unpublished, private (a public character can only bind a public World), deleted or taken down",
      'No se puede usar el mundo vinculado ahora: puede no estar publicado, ser privado (un personaje público solo puede vincular un mundo público), estar eliminado o retirado',
      'O mundo vinculado não pode ser usado agora: ele pode não estar publicado, ser privado (um personagem público só pode vincular um mundo público), ter sido excluído ou removido',
    );
  if (code === '1505011051')
    return tr(
      '服务端认为这个客户端太旧，不能保存带世界观的作品；请升级 yomi',
      'The server takes this client for one too old to save works with a World; update yomi',
      'El servidor considera este cliente demasiado antiguo para guardar obras con un mundo; actualiza yomi',
      'O servidor considera este cliente antigo demais para salvar obras com um mundo; atualize o yomi',
    );
  if (code === '402' || code === '40201' || code === '1503021061')
    return tr('钻石不足', 'Not enough gems', 'No tienes suficientes gemas', 'Gemas insuficientes');
  if (code === 'NETWORK')
    return tr(
      '网络错误，提交结果未知；再次运行同一命令会用原请求重试，不会重复创建',
      "Network error; the outcome is unknown. Running the same command again resends the original request and won't create a second character",
      'Error de red; el resultado es desconocido. Si vuelves a ejecutar el mismo comando, se reenviará la solicitud original y no se creará un segundo personaje',
      'Erro de rede; o resultado é desconhecido. Executar o mesmo comando novamente reenvia a solicitação original e não cria um segundo personagem',
    );
  return tr(
    `提交失败（${code}）`,
    `Submission failed (${code})`,
    `Error en el envío (${code})`,
    `Falha no envio (${code})`,
  );
}

export function readCharacter(result: Json) {
  const character = (result.character ??
    (result.data as Json | undefined)?.character ??
    {}) as Json;
  const npcId = idOf(character.npc_id);
  if (!npcId || npcId === '0')
    throw new UgcFailure(
      'PROTOCOL',
      tr(
        '创建回包没有角色 ID',
        'The create response has no character ID',
        'La respuesta de creación no tiene ID de personaje',
        'A resposta da criação não tem ID de personagem',
      ),
    );
  return {
    npcId,
    version: idOf(character.version) || '0',
    reviewState: Number(character.review_state) || 0,
    reasonCode: typeof character.reason_code === 'string' ? character.reason_code : '',
  };
}

export async function submitCharacter(
  gateway: Gateway,
  state: LocalState,
  character: ResolvedCharacter,
  options: { fresh?: boolean; dryRun?: (body: string) => void } = {},
): Promise<CreateOutcome | null> {
  const draft = state.draft(character.spec.source);
  const key = `create:${draft.draftId}`;
  const record = state.submission(key);
  const pending = record?.pending ?? null;
  const content = contentForSubmission(character, true);
  // The file's own content: the videos go with the first character only (see markVideosBound), so
  // they are not part of what tells an unchanged file from an edited one.
  const digest = sha256(JSON.stringify(contentForSubmission({ ...character, video: null }, true)));
  if (!pending && record?.npcId && !options.fresh && record.version === digest)
    throw new AlreadyCreated(record.npcId);
  let requestId: string;
  let body: string;
  const recovering = Boolean(pending);
  if (pending) {
    requestId = pending.requestId;
    body = pending.body;
  } else {
    requestId = state.receipt(
      'create_ugc_character',
      options.fresh ? key + ':' + Date.now() : key,
      content,
    );
    body = encodeBody(wireIds({ client_request_id: requestId, content }));
  }
  if (options.dryRun) {
    options.dryRun(body);
    return null;
  }
  state.setSubmission(key, {
    npcId: record?.npcId ?? '',
    version: record?.version ?? '',
    reviewState: record?.reviewState ?? 0,
    at: Date.now(),
    pending: { method: 'create_ugc_character', body, requestId },
  });
  let result: Json;
  try {
    // The frozen text is sent as it was frozen (its IDs already bare i64).
    result = await call(gateway, 'npc/create_ugc_character', new RawBody(body));
  } catch (error) {
    if (error instanceof UgcFailure && REFUSED.has(error.code)) {
      state.setSubmission(key, record ? { ...record, pending: null } : null);
      if (!recovering) state.dropReceipt('create_ugc_character', key, content);
    }
    throw error;
  }
  const outcome = readCharacter(result);
  // The sent body carried this draft's videos (features.draft_id): they now belong to this character.
  if (body.includes(draft.draftId)) markVideosBound(state, draft.draftId, outcome.npcId);
  // `version` here keeps the content digest: the same file again is recognized as created.
  state.setSubmission(key, {
    npcId: outcome.npcId,
    version: recovering ? '' : digest,
    reviewState: outcome.reviewState,
    at: Date.now(),
    pending: null,
  });
  return { ...outcome, recovered: recovering };
}
