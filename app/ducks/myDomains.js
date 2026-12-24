import {INVALIDATE_WALLET_REQUESTS, SET_WALLET_NETWORK} from './walletReducer';
import walletClient from '../utils/walletClient';
import * as networks from "hsd/lib/protocol/networks";

const FETCH_MY_NAMES_START = 'app/myDomains/fetchMyNamesStart';
const FETCH_MY_NAMES_STOP = 'app/myDomains/fetchMyNamesStop';
const ADD_NAME = 'app/myDomains/addName';
const ADD_NAMES = 'app/myDomains/addNames';
const SET_NAMES = 'app/myDomains/setNames';

let nextRequestId = 0;
const initialState = {
  names: {},
  isFetching: false,
  errorMessage: '',
  lookup: 'unknown',
  requestId: 0,
};

export const setNames = (names = {}) => ({
  type: SET_NAMES,
  payload: names,
});

export const getMyNames = (refresh = false) => async (dispatch, getState) => {
  const {myDomains, node: {network, chain: {height: currentHeight}}} = getState();
  if (myDomains.isFetching && !refresh) return;

  // A large wallet can still be checking ownership after a wallet switch or
  // rescan. Discard those results before they can replace a newer snapshot.
  const requestId = ++nextRequestId;
  const current = () => getState().myDomains.requestId === requestId;
  dispatch({type: FETCH_MY_NAMES_START, requestId});
  let failure = 'read failed';
  try {
    const result = await walletClient.getNames();
    if (!current()) return;
    const ret = Object.create(null);
    let lookup = result.length ? 'auction filter only' : 'no records';

    const {treeInterval, biddingPeriod, revealPeriod} = networks[network].names;
    const auctionPeriod = treeInterval + 1 + biddingPeriod + revealPeriod;

    for (let i = 0; i < result.length; i++) {
      const domain = result[i];
      const {owner, name, height} = domain;

      // Reveal period hasn't ended, final owner not yet known
      if ((height + auctionPeriod) > currentHeight ) {
        continue;
      }

      failure = 'ownership check failed';
      const coin = await walletClient.getCoin(owner.hash, owner.index);
      if (!current()) return;
      if (lookup !== 'owned found') lookup = 'no owned coins';
      if (coin) {
        ret[name] = domain;
        lookup = 'owned found';
      }
    }

    dispatch({
      type: SET_NAMES,
      payload: ret,
      lookup,
    });

    dispatch({ type: FETCH_MY_NAMES_STOP });

  } catch {
    if (!current()) return;
    dispatch({
      type: FETCH_MY_NAMES_STOP,
      payload: failure,
      error: true,
    });
  }
};

export default function myDomainsReducer(state = initialState, action) {
  const {type, payload, error} = action;
  switch (type) {
    case INVALIDATE_WALLET_REQUESTS:
    case SET_WALLET_NETWORK:
      return initialState;
    case FETCH_MY_NAMES_START:
      return {
        ...state,
        requestId: action.requestId,
        lookup: 'loading',
        isFetching: true,
        errorMessage: '',
      };
    case FETCH_MY_NAMES_STOP:
      return error
        ? {
          ...state,
          isFetching: false,
          lookup: payload,
          errorMessage: payload,
        }
        : {
          ...state,
          isFetching: false,
          errorMessage: '',
        };
    case SET_NAMES:
      return {
        ...state,
        lookup: action.lookup || 'unknown',
        names: payload,
      };
    case ADD_NAMES:
      return {
        ...state,
        names: {
          ...state.names,
          ...payload,
        },
      };
    case ADD_NAME:
      return {
        ...state,
        names: {
          ...state.names,
          [payload.name]: payload,
        },
      };
    default:
      return state;
  }
}
